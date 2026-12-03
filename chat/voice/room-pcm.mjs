export const ROOM_PCM_PROTOCOL = 'room-pcm.v1';
export const ROOM_PCM_BYTES = 640;
const FRAME_HEADER_BYTES = 21;
const SEND_BUFFER_LIMIT = 16 * 1024;
const MAX_SOURCES = 128;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const TOKEN = /^[A-Za-z0-9._~-]{1,256}$/;
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;

function transportError(code) {
  return Object.assign(new Error('Room audio ' + code.replaceAll('-', ' ') + '.'), { code });
}

function socketCode(code) {
  if (code === 4403) return 'refused';
  if (code === 4000) return 'superseded';
  if (code === 4001) return 'withdrawn';
  if (code === 1000) return 'disconnected';
  return 'unavailable';
}

export function decodeRoomPcmFrame(data) {
  if (!(data instanceof ArrayBuffer) || data.byteLength < FRAME_HEADER_BYTES + 1 + ROOM_PCM_BYTES ||
      data.byteLength > FRAME_HEADER_BYTES + 64 + ROOM_PCM_BYTES) return null;
  const view = new DataView(data);
  const length = view.getUint8(0);
  if (!length || length > 64 || data.byteLength !== FRAME_HEADER_BYTES + length + ROOM_PCM_BYTES) return null;
  const principal = String.fromCharCode(...new Uint8Array(data, 1, length));
  if (!ID.test(principal)) return null;
  const offset = 1 + length;
  const epoch = Number(view.getBigUint64(offset));
  const stream = Number(view.getBigUint64(offset + 8));
  if (!positiveInteger(epoch) || !positiveInteger(stream)) return null;
  const seq = view.getUint32(offset + 16);
  return { principal, epoch, stream, seq, pcm: new Uint8Array(data, offset + 20, ROOM_PCM_BYTES) };
}

export function createRoomPcm({
  origin, room, principal, epoch, capability, onFrame = () => {}, onState = () => {},
  fetchImpl = globalThis.fetch?.bind(globalThis), WebSocketImpl = globalThis.WebSocket, timeoutMs = 10_000,
} = {}) {
  const url = new URL(origin);
  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin ||
      (globalThis.location && globalThis.location.origin !== origin) ||
      !ID.test(room) || typeof room !== 'string' || !ID.test(principal) || typeof principal !== 'string' ||
      !positiveInteger(epoch) || typeof capability !== 'string' || !TOKEN.test(capability) ||
      !positiveInteger(timeoutMs)) throw new TypeError('Invalid room audio admission.');
  const root = '/room-media/v1/rooms/' + encodeURIComponent(room);
  const socketUrl = new URL(root + '/socket', url);
  socketUrl.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  let active = null;
  let status = 'disconnected';
  let lastStream = 0;

  function report(state) {
    status = state;
    onState(state);
  }

  function stop(attempt, code) {
    if (active !== attempt) return;
    active = null;
    clearTimeout(attempt.timer);
    attempt.controller.abort();
    attempt.socket?.close(1000);
    attempt.reject(transportError(code));
    report(code);
  }

  function track(attempt, data) {
    const frame = decodeRoomPcmFrame(data);
    if (!frame || frame.principal === principal) {
      stop(attempt, 'invalid-frame');
      return;
    }
    const previous = attempt.sources.get(frame.principal);
    if (previous && (frame.epoch < previous.epoch || frame.stream < previous.stream ||
        (frame.stream === previous.stream && (frame.epoch !== previous.epoch || frame.seq <= previous.seq)))) return;
    if (!previous && attempt.sources.size >= MAX_SOURCES) {
      stop(attempt, 'invalid-frame');
      return;
    }
    const reset = !previous || frame.stream !== previous.stream ||
      frame.epoch !== previous.epoch || frame.seq !== previous.seq + 1;
    attempt.sources.set(frame.principal, { epoch: frame.epoch, stream: frame.stream, seq: frame.seq });
    onFrame({ ...frame, reset });
  }

  function attach(attempt, ticket) {
    const socket = attempt.socket = new WebSocketImpl(socketUrl, [ROOM_PCM_PROTOCOL, 'ticket.' + ticket]);
    socket.binaryType = 'arraybuffer';
    socket.addEventListener('message', ({ data }) => {
      if (active !== attempt) return;
      if (attempt.ready) {
        track(attempt, data);
        return;
      }
      let ready;
      try { if (typeof data === 'string' && data.length <= 512) ready = JSON.parse(data); } catch {}
      if (socket.protocol !== ROOM_PCM_PROTOCOL || ready?.type !== 'ready' ||
          ready.room !== room || ready.principal !== principal || ready.epoch !== epoch ||
          !positiveInteger(ready.stream) || ready.stream <= lastStream) {
        stop(attempt, 'invalid-admission');
        return;
      }
      clearTimeout(attempt.timer);
      lastStream = ready.stream;
      attempt.ready = true;
      attempt.resolve({ room, principal, epoch, stream: lastStream });
      report('connected');
    });
    socket.addEventListener('close', ({ code }) => stop(attempt, socketCode(code)));
    socket.addEventListener('error', () => stop(attempt, 'unavailable'));
  }

  async function join(attempt) {
    try {
      const response = await fetchImpl(new URL(root + '/join', url), {
        method: 'POST', headers: { Authorization: 'Bearer ' + capability },
        cache: 'no-store', credentials: 'omit', redirect: 'error', signal: attempt.controller.signal,
      });
      if (active !== attempt) return;
      if (!response.ok) {
        stop(attempt, response.status === 403 ? 'refused' : 'unavailable');
        return;
      }
      const { ticket, expiresAt, epoch: ticketEpoch } = await response.json();
      if (active !== attempt) return;
      if (typeof ticket !== 'string' || !TOKEN.test(ticket) || ticketEpoch !== epoch ||
          !positiveInteger(expiresAt) || expiresAt <= Date.now()) {
        stop(attempt, 'invalid-admission');
        return;
      }
      attach(attempt, ticket);
    } catch {
      stop(attempt, 'unavailable');
    }
  }

  function connect() {
    if (active) return active.promise;
    const attempt = { controller: new AbortController(), sources: new Map(), ready: false };
    attempt.promise = new Promise((resolve, reject) => Object.assign(attempt, { resolve, reject }));
    active = attempt;
    attempt.timer = setTimeout(() => stop(attempt, 'unavailable'), timeoutMs);
    report('connecting');
    if (active === attempt) void join(attempt);
    return attempt.promise;
  }

  function disconnect() {
    if (active) stop(active, 'disconnected');
    else if (status !== 'disconnected') report('disconnected');
  }

  function send(frame) {
    const attempt = active;
    if (!attempt?.ready || attempt.socket.readyState !== 1 ||
        !(frame instanceof Uint8Array) || frame.byteLength !== ROOM_PCM_BYTES) return false;
    if (attempt.socket.bufferedAmount + frame.byteLength > SEND_BUFFER_LIMIT) {
      stop(attempt, 'backpressure');
      return false;
    }
    try {
      attempt.socket.send(frame);
      return true;
    } catch {
      stop(attempt, 'unavailable');
      return false;
    }
  }

  return Object.freeze({ connect, disconnect, send, state: () => status });
}
