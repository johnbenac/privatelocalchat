// T434 guest wire binding. The selected profile comes from the hosting page.
const root = '/v1/managed-guests/';
const maxResponseBytes = 65536;
const quiet = Object.freeze({ ok: false, state: 'closed' });
const uncertain = Object.freeze({ ok: false, state: 'uncertain' });
const unavailable = Object.freeze({ ok: false, state: 'unavailable' });
const validOperationId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(id);
export const managedRoomActions = Object.freeze(['room-join', 'room-read', 'room-post', 'asset-read']);
const actionsFor = new Set(['read', 'work', ...managedRoomActions]);

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function selectedProfile(profile, receiverOrigin) {
  const bridge = new URL(profile.bridgeOrigin);
  const receiver = new URL(receiverOrigin);
  const { audience, encounter, resource, actions, wireProfileId } = profile;
  if (receiver.protocol !== 'https:' || receiver.origin !== profile.receiverOrigin ||
      bridge.protocol !== 'https:' || bridge.origin !== profile.bridgeOrigin ||
      ![audience, encounter, resource].every(s => typeof s === 'string' && s.length > 0 && s.length <= 512) ||
      !Array.isArray(actions) || actions.length === 0 || actions.length > actionsFor.size ||
      new Set(actions).size !== actions.length || !actions.every(action => actionsFor.has(action)) ||
      (actions.some(action => managedRoomActions.includes(action)) &&
        (!actions.every(action => managedRoomActions.includes(action)) || wireProfileId !== undefined)) ||
      (wireProfileId !== undefined && (typeof wireProfileId !== 'string' || !wireProfileId || wireProfileId.length > 200))) {
    throw new TypeError('Invalid managed room profile');
  }
  return { bridge: bridge.origin, scope: { audience, encounter, resource }, actions: [...actions], wireProfileId };
}

// Call during receiving page startup, before loading optional scripts or assets.
export function consumeManagedGuestInvitation(location, history) {
  const values = new URLSearchParams(location.hash.slice(1)).getAll('invite');
  if (values.length === 0) return null;
  history.replaceState(history.state, '', location.pathname + location.search);
  return values.length === 1 && /^[a-f0-9]{64}$/.test(values[0]) ? values[0] : null;
}

function outcome(value, encounter, expectedNativeId) {
  if (!record(value) || typeof value.ok !== 'boolean') throw new TypeError('Invalid guest frame');
  const { ok, state, code, result: original, progress } = value;
  const result = { ok };
  if (typeof state === 'string') result.state = state;
  if (typeof code === 'string') result.code = code;
  if (!ok) return result;
  const snapshot = progress ?? original;
  if (record(snapshot) && ['recorded', 'uncertain', 'refused'].includes(snapshot.state)) {
    if ((original?.id && progress?.id && original.id !== progress.id) ||
        (!expectedNativeId && snapshot.state !== 'refused') ||
        (original?.id && original.id !== expectedNativeId) ||
        (progress?.id && progress.id !== expectedNativeId) ||
        (snapshot.state !== 'refused' && snapshot.id !== expectedNativeId)) {
      throw new TypeError('Mismatched original');
    }
    const states = Array.isArray(snapshot.states) ? snapshot.states : [];
    result.receipts = ['accepted', 'delivered', 'exposed', 'interpreted', 'persisted']
      .filter(receipt => states.includes(receipt));
    result.runtime = snapshot.state;
    result.pending = snapshot.pending === true;
    result.replies = [];
    if (snapshot.state === 'recorded' && typeof snapshot.id === 'string' && Array.isArray(progress?.replies)) {
      for (const reply of progress.replies) {
        if (reply?.kind === 'reply' && typeof reply.id === 'string' && reply.encounter === encounter &&
            Array.isArray(reply.causes) && reply.causes.length === 1 && reply.causes[0] === snapshot.id &&
            reply.audience?.kind === 'encounter' && reply.expression === 'said' &&
            typeof reply.delivered === 'string') {
          result.replies.push({ id: reply.id, text: reply.delivered, interrupted: reply.status === 'interrupted' });
        }
      }
    }
  } else if (expectedNativeId && record(original)) {
    throw new TypeError('Expected a native original');
  } else if (state === 'terminal' && record(original) && typeof original.text === 'string') {
    result.text = original.text;
  }
  return result;
}

// T1797 maps the requested managed original to one exact native T440 UUID.
async function nativeId(profileId, participant, encounter, epoch, id, words) {
  async function digest(input) {
    const bytes = new TextEncoder().encode(JSON.stringify(input));
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
  }
  const fingerprint = await digest(['echo', words]);
  const hash = await digest(['platform/hosted-encounter/1', profileId, participant, encounter, epoch, id, fingerprint]);
  return [hash.slice(0, 8), hash.slice(8, 12), '8' + hash.slice(13, 16),
    '8' + hash.slice(17, 20), hash.slice(20, 32)].join('-');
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
  const { bridge, scope, actions, wireProfileId } = config;
  const originals = new Map();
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
  if (!admitted.ok) return outcome(admitted, scope.encounter);
  if (typeof admitted.session !== 'string' || !admitted.session ||
      ((wireProfileId || actions.includes('room-join')) && (typeof admitted.participantId !== 'string' || !admitted.participantId.trim() ||
        !Number.isSafeInteger(admitted.epoch) || admitted.epoch < 0))) return unavailable;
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
    originals.clear();
  }, { once: true });

  async function call(path, fields) {
    if (ended.aborted) return quiet;
    try {
      const response = await json(path, { ...fields, session });
      return ended.aborted ? quiet : outcome(response, scope.encounter, originals.get(fields.id));
    } catch { return ended.aborted ? quiet : path === 'work' ? uncertain : unavailable; }
  }

  async function subscribe(id, onFrame) {
    if (!validOperationId(id) || typeof onFrame !== 'function' || ended.aborted) return quiet;
    if (wireProfileId && !originals.has(id)) return unavailable;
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
        last = outcome(frame, scope.encounter, originals.get(id));
        onFrame(last);
        return isCurrent() && last.ok && last.state !== 'cancelled' &&
          (last.runtime ? last.pending : last.state !== 'terminal');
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
    async room(operation, fields = {}) {
      if (!managedRoomActions.includes(operation) || !actions.includes(operation) || ended.aborted) return quiet;
      const request = AbortSignal.any([ended, AbortSignal.timeout(operation === 'room-post' ? 90000 : 10000)]);
      try {
        const response = await fetchRequest(receiverOrigin + '/v1/plc-room', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...fields, operation, session }), signal: request,
          cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
        });
        const value = await readLines(response, request, () => !request.aborted, value => value, true);
        return ended.aborted ? quiet : value;
      } catch { return ended.aborted ? quiet : operation === 'room-post' ? uncertain : unavailable; }
    },
    reconnect: () => call('reconnect', { action: 'read' }),
    read: id => validOperationId(id) && (!wireProfileId || originals.has(id)) ? call('read', { id }) : unavailable,
    async work(id, text) {
      if (!validOperationId(id) || typeof text !== 'string' || new TextEncoder().encode(text).length > 256) {
        return unavailable;
      }
      if (wireProfileId) {
        try {
          const expected = await nativeId(wireProfileId, admitted.participantId, scope.encounter, admitted.epoch, id, text);
          if (ended.aborted) return quiet;
          if (originals.has(id) && originals.get(id) !== expected) return unavailable;
          originals.set(id, expected);
        } catch { return unavailable; }
      }
      return call('work', { id, text });
    },
  };
}
