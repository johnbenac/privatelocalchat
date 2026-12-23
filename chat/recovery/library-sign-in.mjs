// Signing in to the library service that the site's identity provider names (T3426, T3643; docs/HOSTED-COPY.md), so that a hosted copy needs no typed address and no typed token.
//
// createLibrarySignIn({ providers, session, flush, start, request?, now? })
//   providers  the site's identityProviders; the first one with a `libraryOrigin` is used. null is returned when none has one: the app names no service itself.
//   session    the vault's session store; it keeps one note over the way to the provider and back: that the sign-in is for the hosted copy
//   start(id)  goes to the provider (index.html); the page is left
// -> { label, address, ready(), token(), begin(), returning(issuer), finish(handoff), end() }
//
// The provider's statement is short-lived and works once: it is exchanged at once for the service's token. The token is in this page's memory only; a reload needs a new sign-in.
export const SIGN_IN_KEY = 'plc.librarySignIn.v1';
const WAY = 10 * 60 * 1000;      // how long the way to the provider and back may take
const EARLY = 60 * 1000;         // a token about to end counts as ended, so that a step does not break in its middle
const CODES = { not_admitted: 'not_admitted', rate_limited: 'rate_limited', quota_exceeded: 'quota_exceeded' };

const b64u = (text) => btoa(Array.from(new TextEncoder().encode(text), (b) => String.fromCharCode(b)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const refused = (code) => Object.assign(new Error(code), { code });

export function createLibrarySignIn({ providers = [], session, flush = async () => {}, start, request = (...a) => fetch(...a), now = Date.now }) {
  const provider = providers.find((p) => p.libraryOrigin); if (!provider) return null;
  const address = provider.libraryOrigin;
  let held = null;               // { token, expiresAt }
  const ready = () => Boolean(held && held.expiresAt - EARLY > now());
  return Object.freeze({
    label: provider.label, address, ready,
    /** For Platform's connect(): the present token, asked for before each request. An ended one is not sent. */
    token: () => (ready() ? held.token : ''),
    end() { held = null; },
    async begin() {
      session.setItem(SIGN_IN_KEY, JSON.stringify({ provider: provider.id, at: now() })); await flush();
      try { await start(provider.id); } catch (error) { session.removeItem(SIGN_IN_KEY); throw error; }
    },
    /** Was the sign-in that just came back for the hosted copy? Says so once. */
    returning(issuer) {
      let note = null; try { note = JSON.parse(session.getItem(SIGN_IN_KEY)); } catch {}
      session.removeItem(SIGN_IN_KEY);
      return note?.provider === provider.id && issuer === provider.issuer && now() - note.at >= 0 && now() - note.at <= WAY;
    },
    /** `handoff`: what the provider's client gave. Throws an error with a code of hosted-copy.mjs. */
    async finish(handoff) {
      held = null; let answer, body = null;
      if (typeof handoff?.assertion !== 'string') throw refused('sign_in_failed');
      try {
        answer = await request(address + '/library/v1/session', { method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
          headers: { Authorization: 'Bearer ' + b64u(handoff.assertion) }, signal: AbortSignal.timeout(20000) });
      } catch { throw refused('service_unreachable'); }
      try { body = await answer.json(); } catch {}
      if (!answer.ok) throw refused(CODES[body?.error?.code] ?? (answer.status >= 500 ? 'service_unavailable' : 'sign_in_failed'));
      if (typeof body?.token !== 'string' || !body.token || !Number.isSafeInteger(body.expiresAt)) throw refused('answer_invalid');
      held = { token: body.token, expiresAt: body.expiresAt };
    },
  });
}
