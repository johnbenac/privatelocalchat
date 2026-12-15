import { MAX_FILE_BYTES } from './selected-report-wire.mjs';

const JSON_LIMIT = 256 * 1024;
const FILE_LIMIT = 3 * 1024 * 1024;
const BASE = '/plc-experience/v1/transfer/';
const refusal = code => Object.assign(new Error('Private transfer: ' + code), { code });

async function bounded(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) throw refusal('missing-response');
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) throw refusal('response-too-large');
      chunks.push(value);
    }
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

// The page speaks only to its same-origin operator bridge. The grant, the pair
// key and the endpoint credential never leave the Node process.
export function createBrowserPrivateTransfer({ fetchImpl = globalThis.fetch } = {}) {
  async function post(action, body, { signal, bytes = false, limit = MAX_FILE_BYTES } = {}) {
    const response = await fetchImpl(BASE + action, {
      method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', signal,
      headers: { 'content-type': body instanceof Uint8Array ? 'application/octet-stream' : 'application/json' },
      body: body instanceof Uint8Array ? body : JSON.stringify(body ?? {}),
    });
    const type = response.headers.get('content-type')?.split(';')[0];
    if (bytes && response.ok) {
      if (type !== 'application/octet-stream') throw refusal('wrong-content-type');
      return bounded(response, limit);
    }
    if (type !== 'application/json') throw refusal('bridge-unavailable');
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await bounded(response, JSON_LIMIT)));
    if (!response.ok) throw refusal(typeof data.code === 'string' ? data.code : 'bridge-unavailable');
    return data;
  }
  return Object.freeze({
    profile: ({ signal } = {}) => post('profile', {}, { signal }),
    inbox: ({ signal } = {}) => post('inbox', {}, { signal }),
    importFile(bytes, { signal } = {}) {
      if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > FILE_LIMIT) throw refusal('invalid-file');
      return post('import', bytes, { signal });
    },
    read: ({ operationId, id }, { signal } = {}) => post('read', { operationId, id }, { signal, bytes: true, limit: FILE_LIMIT }),
    discard: ({ operationId }, { signal } = {}) => post('discard', { operationId }, { signal }),
    // the same choice, sealed and handed by the operator process to its one configured private endpoint
    async send(bytes, { signal } = {}) {
      if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > FILE_LIMIT) throw refusal('invalid-file');
      return post('send', bytes, { signal });
    },
    // the person's choice (JSON bytes) in, a sealed file out: sealed by the operator process, never in the page
    prepare(bytes, { signal } = {}) {
      if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > FILE_LIMIT) throw refusal('invalid-file');
      return post('prepare', bytes, { signal, bytes: true, limit: FILE_LIMIT });
    },
  });
}
