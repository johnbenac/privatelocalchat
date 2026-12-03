// T434 guest wire binding. The selected profile comes from the hosting page.
const root = '/v1/managed-guests/';
const maxResponseBytes = 65536;
const quiet = Object.freeze({ ok: false, state: 'closed' });
const uncertain = Object.freeze({ ok: false, state: 'uncertain' });
const unavailable = Object.freeze({ ok: false, state: 'unavailable' });
const validOperationId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(id);
const actionsFor = new Set(['read', 'work']);

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function selectedProfile(profile, receiverOrigin) {
  const bridge = new URL(profile.bridgeOrigin);
  const receiver = new URL(receiverOrigin);
  const { audience, encounter, resource, actions } = profile;
  if (receiver.protocol !== 'https:' || receiver.origin !== profile.receiverOrigin ||
      bridge.protocol !== 'https:' || bridge.origin !== profile.bridgeOrigin ||
      ![audience, encounter, resource].every(s => typeof s === 'string' && s.length > 0 && s.length <= 512) ||
      !Array.isArray(actions) || actions.length === 0 || actions.length > actionsFor.size ||
      new Set(actions).size !== actions.length || !actions.every(action => actionsFor.has(action))) {
    throw new TypeError('Invalid managed room profile');
  }
  return { bridge: bridge.origin, scope: { audience, encounter, resource }, actions: [...actions] };
}

// Call during receiving page startup, before loading optional scripts or assets.
export function consumeManagedGuestInvitation(location, history) {
  const values = new URLSearchParams(location.hash.slice(1)).getAll('invite');
  if (values.length === 0) return null;
  history.replaceState(history.state, '', location.pathname + location.search);
  return values.length === 1 && /^[a-f0-9]{64}$/.test(values[0]) ? values[0] : null;
}

function outcome(value) {
  if (!record(value) || typeof value.ok !== 'boolean') throw new TypeError('Invalid guest frame');
  const { ok, state, code } = value;
  const result = { ok };
  if (typeof state === 'string') result.state = state;
  if (typeof code === 'string') result.code = code;
  if (ok && state === 'terminal' && record(value.result) && typeof value.result.text === 'string') {
    result.text = value.result.text;
  }
  return result;
}

async function readLines(response, signal, isCurrent, onLine, singleDocument = false) {
  const reader = response.body?.getReader();
  if (!reader) throw new TypeError('Missing guest body');
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  let size = 0;
  try {
    while (isCurrent()) {
      const { done, value } = await reader.read();
      if (!isCurrent()) return;
      if (!done) {
        size += value.byteLength;
        if (size > maxResponseBytes) throw new RangeError('Guest response exceeds limit');
      }
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      if (singleDocument) {
        if (done) return onLine(JSON.parse(buffer));
        continue;
      }
      let end;
      while ((end = buffer.indexOf('\n')) >= 0 && isCurrent()) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (line.trim() && !onLine(JSON.parse(line))) return;
      }
      if (done) {
        if (buffer.trim()) throw new TypeError('Incomplete guest frame');
        return;
      }
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

export async function joinManagedGuest(profile, { bearer, receiverOrigin, signal, fetchRequest = fetch }) {
  let config;
  try { config = selectedProfile(profile, receiverOrigin); } catch { return unavailable; }
  if (!bearer || signal?.aborted) return quiet;

  const lifetime = new AbortController();
  const ended = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
  const { bridge, scope, actions } = config;
  let session;
  let subscription;
  const post = (path, fields, operationSignal) => fetchRequest(bridge + root + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...scope, ...fields }),
    cache: 'no-store',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    signal: operationSignal,
  });

  async function json(path, fields) {
    const request = AbortSignal.any([ended, AbortSignal.timeout(10000)]);
    const response = await post(path, fields, request);
    const value = await readLines(response, request, () => !request.aborted, value => value, true);
    if (!record(value) || typeof value.ok !== 'boolean') throw new TypeError('Invalid guest response');
    return value;
  }

  let admitted;
  try { admitted = await json('join', { bearer, actions }); } catch {
    return ended.aborted ? quiet : unavailable;
  }
  if (ended.aborted) return quiet;
  if (!admitted.ok) return outcome(admitted);
  if (typeof admitted.session !== 'string' || !admitted.session) return unavailable;
  session = admitted.session;

  function stop() {
    const previous = subscription;
    subscription = undefined;
    previous?.abort();
  }

  function close() {
    stop();
    session = undefined;
    lifetime.abort();
  }

  ended.addEventListener('abort', () => {
    stop();
    session = undefined;
  }, { once: true });

  async function call(path, fields) {
    if (ended.aborted) return quiet;
    try {
      const response = await json(path, { ...fields, session });
      return ended.aborted ? quiet : outcome(response);
    } catch { return ended.aborted ? quiet : path === 'work' ? uncertain : unavailable; }
  }

  async function subscribe(id, onFrame) {
    if (!validOperationId(id) || typeof onFrame !== 'function' || ended.aborted) return quiet;
    stop();
    const current = new AbortController();
    subscription = current;
    const request = AbortSignal.any([ended, current.signal, AbortSignal.timeout(10000)]);
    const isCurrent = () => subscription === current && !request.aborted;
    let last;
    try {
      const response = await post('subscribe', { id, session }, request);
      if (!isCurrent()) {
        void response.body?.cancel().catch(() => {});
        return quiet;
      }
      if (!response.ok || response.headers.get('Content-Type')?.split(';')[0] !== 'application/x-ndjson') {
        void response.body?.cancel().catch(() => {});
        return unavailable;
      }
      await readLines(response, request, isCurrent, frame => {
        if (!isCurrent()) return false;
        last = outcome(frame);
        onFrame(last);
        return isCurrent() && last.ok && last.state !== 'terminal' && last.state !== 'cancelled';
      });
      return isCurrent() ? last ?? { ok: true, state: 'stream-ended' } : quiet;
    } catch { return isCurrent() ? unavailable : quiet; }
    finally { if (subscription === current) subscription = undefined; }
  }

  return {
    ok: true,
    participantId: admitted.participantId,
    close,
    stop,
    subscribe,
    reconnect: () => call('reconnect', { action: 'read' }),
    read: id => validOperationId(id) ? call('read', { id }) : unavailable,
    work: (id, text) => validOperationId(id) && typeof text === 'string'
      ? call('work', { id, text }) : unavailable,
  };
}
