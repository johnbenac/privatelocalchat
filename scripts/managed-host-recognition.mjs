import { beginHandoff, finishHandoff } from '../vendor/identity/issuer-client/client.mjs';
import { identityHandoffConfig } from '../chat/connections/identity-flow.mjs';
import { receiveIdentityReturn } from '../chat/connections/identity-return.mjs';

export const managedHostOrigin = 'https://t1797-receiver.invalid:18798';
export const managedHostClient = 'plc-t458-host';
export const managedHostReturn = managedHostOrigin + '/connect/return';

function recognitionBearer(assertion) {
  const bytes = new TextEncoder().encode(assertion);
  return 'Bearer ' + btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/**
 * One operator document owns this proof. The T32 client stores only the
 * pending PKCE transaction across navigation. The verified assertion remains
 * in this closure and can be supplied to a host transport until it expires.
 */
export function createManagedHostRecognition(provider, {
  browser = window, start = beginHandoff, finish = finishHandoff,
  fetchDocument = browser.fetch.bind(browser), now = Date.now,
} = {}) {
  const selected = identityHandoffConfig(provider, browser.location.origin);
  if (!selected.ok || selected.config.clientId !== managedHostClient ||
      selected.config.redirectUri !== managedHostReturn) {
    throw new TypeError('Invalid managed host identity profile');
  }
  let proof;
  let starting = false;
  let completing = false;
  let closed = false;
  const close = () => {
    closed = true;
    proof = undefined;
    browser.removeEventListener('pagehide', close);
  };
  browser.addEventListener('pagehide', close, { once: true });

  async function begin() {
    if (closed || starting || completing) return false;
    proof = undefined;
    starting = true;
    try {
      await start(selected.config);
      return !closed;
    } catch { return false; }
    finally { starting = false; }
  }

  async function complete() {
    if (closed || starting || completing || browser.location.pathname !== '/connect/return') {
      return false;
    }
    const url = new URL(browser.location.href);
    if (!url.search) return false;
    completing = true;
    proof = undefined;
    let assertion;
    const clearReturn = () => browser.history.replaceState(null, '', managedHostReturn);
    try {
      // The verified client accepts the exact callback URL even after the
      // visible query has been removed. Strip it before fetching documents.
      clearReturn();
      const verification = await receiveIdentityReturn({
        url, providers: [provider], clearReturn, fetchDocument, now,
        async finishHandoff(config, callback) {
          const handoff = await finish(config, callback);
          assertion = handoff.assertion;
          return handoff;
        },
      });
      if (!verification.ok) return false;
      if (closed) {
        verification.cancel();
        return false;
      }
      const result = await verification.save({
        async add(verified) {
          if (closed || verified.validUntil <= now()) return { ok: false };
          proof = { authorization: recognitionBearer(assertion), validUntil: verified.validUntil };
          return { ok: true };
        },
      });
      return result.ok && !closed;
    } catch { return false; }
    finally { completing = false; }
  }

  function authorize({ signal } = {}) {
    if (!proof || closed || signal?.aborted) return null;
    if (proof.validUntil <= now()) {
      proof = undefined;
      return null;
    }
    return proof.authorization;
  }

  return { begin, complete, authorize, close };
}
