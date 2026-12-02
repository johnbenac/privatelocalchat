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

async function readSignedDocument(fetchDocument, url, signal) {
  const response = await fetchDocument(url, {
    credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', signal
  });
  if (!response.ok || !response.body) throw new Error('identity-document-unavailable');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let text = '', bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > IDENTITY_DOCUMENT_MAX_BYTES) throw new Error('identity-document-too-large');
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export async function receiveIdentityReturn({
  url, providers, finishHandoff, clearReturn, fetchDocument = globalThis.fetch,
  now = () => Date.now()
}) {
  const provider = callbackProvider(url, providers);
  const selected = provider && identityHandoffConfig(provider, url.origin);
  if (!selected?.ok) {
    clearReturn();
    return refuse('invalid-callback');
  }

  let handoff;
  try {
    // The pinned client needs the current URL and clears it synchronously
    // before reading its one-time state or making the exchange request.
    handoff = await finishHandoff(selected.config);
  } catch {
    clearReturn();
    return refuse('exchange-refused');
  }

  const urls = identityDocumentUrls(provider);
  const signal = AbortSignal.timeout(10000);
  let discovery, keySet;
  try {
    [discovery, keySet] = await Promise.all([
      readSignedDocument(fetchDocument, urls.discovery, signal),
      readSignedDocument(fetchDocument, urls.keySet, signal)
    ]);
  } catch {
    return refuse('identity-documents-unavailable');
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
      return pending ? links.add(pending) : refuse('no-pending-link');
    }
  };
}
