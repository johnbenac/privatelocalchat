// Complete recognition through the pinned browser client. This module keeps
// the verified proof in a closure until the app can write to its link store.
import {
  IDENTITY_DOCUMENT_MAX_BYTES, identityDocumentUrls, identityHandoffConfig, verifyIdentityHandoff
} from './identity-flow.mjs';

const callbackFields = ['code', 'state', 'iss'];
const callbackValue = /^[A-Za-z0-9_-]{43}$/;
const refuse = code => ({ ok: false, code });

function callbackProvider(url, providers) {
  if (url.pathname !== '/connect/return' || url.hash || url.search.length > 1024) return null;
  const params = url.searchParams;
  if (params.size !== callbackFields.length ||
      callbackFields.some(field => params.getAll(field).length !== 1) ||
      !callbackValue.test(params.get('code')) || !callbackValue.test(params.get('state'))) return null;
  return providers.find(provider => provider.issuer === params.get('iss')) ?? null;
}

class InvalidIdentityDocument extends Error {}

async function readSignedDocument(fetchDocument, url, signal) {
  const response = await fetchDocument(url, {
    credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', signal
  });
  if (response.status >= 500) throw new Error('identity-document-unavailable');
  if (!response.ok || !response.body) throw new InvalidIdentityDocument();
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let text = '', bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > IDENTITY_DOCUMENT_MAX_BYTES) throw new InvalidIdentityDocument();
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error instanceof TypeError ? new InvalidIdentityDocument() : error;
  } finally {
    reader.releaseLock();
  }
}

export async function receiveIdentityReturn({
  url, providers, finishHandoff, clearReturn, fetchDocument = globalThis.fetch,
  cache = null, now = () => Date.now()
}) {
  const provider = callbackProvider(url, providers);
  const selected = provider && identityHandoffConfig(provider, url.origin);
  if (!selected?.ok) {
    clearReturn();
    return refuse('invalid-callback');
  }

  let handoff;
  try {
    // A client that accepts the captured URL can exchange after the host
    // has already removed the callback query from browser history.
    handoff = await finishHandoff(selected.config, { callbackUrl: url.href });
  } catch {
    clearReturn();
    return refuse('exchange-refused');
  }

  const urls = identityDocumentUrls(provider);
  const signal = AbortSignal.timeout(10000);
  const [discoveryRead, keySetRead] = await Promise.allSettled([
    readSignedDocument(fetchDocument, urls.discovery, signal),
    readSignedDocument(fetchDocument, urls.keySet, signal)
  ]);
  let discovery, keySet;
  const fromCache = discoveryRead.status !== 'fulfilled' || keySetRead.status !== 'fulfilled';
  if (fromCache) {
    if ([discoveryRead, keySetRead].some(read => read.reason instanceof InvalidIdentityDocument)) {
      return refuse('identity-documents-unavailable');
    }
    const cached = await cache?.read(provider);
    if (!cached) return refuse('identity-documents-unavailable');
    ({ discovery, keySet } = cached);
  } else {
    discovery = discoveryRead.value;
    keySet = keySetRead.value;
  }
  let proof;
  try { proof = await verifyIdentityHandoff({ provider, handoff, discovery, keySet, now: now() }); }
  catch { return refuse('identity-verification-failed'); }
  if (!proof.ok) return refuse(proof.code);

  return {
    ok: true,
    cancel() { proof = null; },
    async save(links) {
      const pending = proof;
      proof = null;
      if (!pending) return refuse('no-pending-link');
      const result = await links.add(pending);
      if (result.ok && !fromCache) {
        await cache?.write(provider, { discovery, keySet, expiresAt: pending.documentsValidUntil });
      }
      return result;
    }
  };
}
