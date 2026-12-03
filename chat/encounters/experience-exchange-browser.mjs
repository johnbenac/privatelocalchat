import { MAX_FILE_BYTES, readSelectedReport } from './selected-report-wire.mjs';

const JSON_LIMIT = 128 * (4096 + 1024);

function refusal(code) {
  return Object.assign(new Error('Experience exchange: ' + code), { code });
}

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
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

// The browser speaks only to its same-origin operator bridge. Mailbox
// credentials, destination control and publisher methods stay in the native host.
export function createBrowserExperienceExchange({ recipient, fetchImpl = globalThis.fetch } = {}) {
  async function post(action, payload, signal) {
    const response = await fetchImpl('/plc-experience/v1/' + action, {
      method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal,
    });
    if (action === 'read' && response.ok) {
      if (response.headers.get('content-type')?.split(';')[0] !== 'application/octet-stream') throw refusal('wrong-content-type');
      return bounded(response, MAX_FILE_BYTES);
    }
    if (response.headers.get('content-type')?.split(';')[0] !== 'application/json') throw refusal('bridge-unavailable');
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await bounded(response, JSON_LIMIT)));
    if (!response.ok) throw refusal(typeof data.code === 'string' ? data.code : 'bridge-unavailable');
    return data;
  }

  return Object.freeze({
    profile: ({ signal } = {}) => post('profile', {}, signal),
    open: ({ checkpoint, signal } = {}) => post('open', { checkpoint }, signal),
    async read({ entry, receipt }, { previous, signal } = {}) {
      const bytes = await post('read', { entry, receipt, previous }, signal);
      const result = await readSelectedReport(bytes, { recipient, previous });
      if (!result.ok) throw refusal(result.code);
      return { bytes, report: result.report };
    },
    admit: ({ entry, receipt }, { decision, signal } = {}) => post('admit', { entry, receipt, decision }, signal),
    reconcile: ({ entry, receipt }, { signal } = {}) => post('reconcile', { entry, receipt }, signal),
    checkpoint: ({ entry, receipt }, { signal } = {}) => post('checkpoint', { entry, receipt }, signal),
    resnapshot: ({ signal } = {}) => post('resnapshot', {}, signal),
  });
}
