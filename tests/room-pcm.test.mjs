import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoomPcm, decodeRoomPcmFrame, ROOM_PCM_PROTOCOL } from '../chat/voice/room-pcm.mjs';

const origin = 'http://127.0.0.1:4321';
const frame = (seq, { principal = 'agent', epoch = 2, stream = 3 } = {}) => {
  const id = new TextEncoder().encode(principal);
  const data = new ArrayBuffer(21 + id.length + 640);
  const view = new DataView(data);
  view.setUint8(0, id.length);
  new Uint8Array(data, 1, id.length).set(id);
  view.setBigUint64(1 + id.length, BigInt(epoch));
  view.setBigUint64(9 + id.length, BigInt(stream));
  view.setUint32(17 + id.length, seq);
  new Uint8Array(data, 21 + id.length).fill(42);
  return data;
};

function fixture(options = {}) {
  const sockets = [], requests = [], states = [], frames = [];
  class Socket extends EventTarget {
    constructor(url, protocols) {
      super();
      Object.assign(this, { url, protocols, bufferedAmount: 0, readyState: 1, protocol: ROOM_PCM_PROTOCOL, sent: [] });
      sockets.push(this);
    }
    close(code) { this.readyState = 3; this.emit('close', { code }); }
    send(data) { this.sent.push(data); }
    emit(type, payload = {}) { this.dispatchEvent(Object.assign(new Event(type), payload)); }
    ready(stream, fields = {}) {
      this.emit('message', { data: JSON.stringify({ type: 'ready', room: 'work:room', principal: 'human', epoch: 1, stream, ...fields }) });
    }
  }
  const adapter = createRoomPcm({
    origin, room: 'work:room', principal: 'human', epoch: 1, capability: 'ephemeral-capability',
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return { ok: true, json: async () => ({ticket: 'ticket-' + requests.length, expiresAt: Date.now() + 1000, epoch: 1}) };
    },
    WebSocketImpl: Socket, onFrame: item => frames.push(item), onState: state => states.push(state), ...options,
  });
  return { adapter, sockets, requests, states, frames };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('joins the exact room, relies on verified ready, and reconnects with a fresh ticket', async () => {
  const {adapter, sockets, requests, states} = fixture();
  const first = adapter.connect();
  assert.equal(adapter.connect(), first);
  await tick();
  const a = sockets[0];
  assert.equal(requests[0].url.href, origin + '/room-media/v1/rooms/work%3Aroom/join');
  assert.equal(requests[0].init.headers.Authorization, 'Bearer ephemeral-capability');
  assert.equal(requests[0].init.redirect, 'error');
  assert.equal(a.url.href, 'ws://127.0.0.1:4321/room-media/v1/rooms/work%3Aroom/socket');
  assert.deepEqual(a.protocols, [ROOM_PCM_PROTOCOL, 'ticket.ticket-1']);
  assert.equal(a.binaryType, 'arraybuffer');
  a.emit('open');
  assert.equal(adapter.state(), 'connecting');
  assert.equal(adapter.send(new Uint8Array(640)), false);
  a.ready(1);
  assert.deepEqual(await first, {room: 'work:room', principal: 'human', epoch: 1, stream: 1});
  assert.equal(adapter.send(new Uint8Array(640)), true);
  assert.equal(adapter.send(new Uint8Array(641)), false);
  adapter.disconnect();
  const next = adapter.connect();
  await tick();
  const b = sockets[1];
  assert.deepEqual(b.protocols, [ROOM_PCM_PROTOCOL, 'ticket.ticket-2']);
  a.emit('close', { code: 4001 }); // Stale socket cannot stop the new attempt.
  b.ready(2);
  assert.equal((await next).stream, 2);
  b.emit('close', { code: 4001 });
  assert.equal(adapter.state(), 'withdrawn');
  assert.equal(adapter.send(new Uint8Array(640)), false);
  assert.deepEqual(states, ['connecting', 'connected', 'disconnected', 'connecting', 'connected', 'withdrawn']);
});

test('attributes exact samples and clears per-source ordering on reconnect', async () => {
  const {adapter, sockets, frames} = fixture();
  const first = adapter.connect();
  await tick();
  const a = sockets[0];
  a.ready(1);
  await first;
  for (const f of [frame(0), frame(0), frame(2), frame(1), frame(3), frame(0, {stream: 4}),
    frame(0, {epoch: 1, stream: 5}), frame(0, {epoch: 3, stream: 6})]) {
    a.emit('message', { data: f });
  }
  assert.deepEqual(frames.map(({principal, epoch, stream, seq, reset}) => [principal, epoch, stream, seq, reset]), [
    ['agent', 2, 3, 0, true], ['agent', 2, 3, 2, true], ['agent', 2, 3, 3, false],
    ['agent', 2, 4, 0, true], ['agent', 3, 6, 0, true],
  ]);
  assert.deepEqual(frames[0].pcm, new Uint8Array(640).fill(42));
  adapter.disconnect();
  const second = adapter.connect();
  await tick();
  sockets[1].ready(2);
  await second;
  sockets[1].emit('message', { data: frame(11, {epoch: 3, stream: 6}) });
  assert.equal(frames.at(-1).reset, true);
  sockets[1].emit('message', { data: frame(0, {principal: 'human'}) });
  assert.equal(adapter.state(), 'invalid-frame');
});

test('refuses mismatched identity and browser grant denial', async () => {
  const { adapter, sockets } = fixture();
  const first = adapter.connect();
  await tick();
  sockets[0].ready(1, { principal: 'other' });
  await assert.rejects(first, { code: 'invalid-admission' });
  const denied = fixture({ fetchImpl: async () => ({ok: false, status: 403}) });
  await assert.rejects(denied.adapter.connect(), { code: 'refused' });
  assert.equal(denied.sockets.length, 0);
  assert.equal(decodeRoomPcmFrame(frame(0, {stream: 2n ** 54n})), null);
  assert.equal(decodeRoomPcmFrame(frame(0).slice(0, -1)), null);
});

test('leaving during join aborts the fetch and prevents late socket creation', async () => {
  let signal, resolve;
  const { adapter, sockets } = fixture({ fetchImpl: async (_url, init) => {
    signal = init.signal;
    return new Promise(done => { resolve = done; });
  } });
  const pending = adapter.connect();
  adapter.disconnect();
  assert.equal(signal.aborted, true);
  await assert.rejects(pending, { code: 'disconnected' });
  resolve({ ok: true, json: async () => ({ ticket: 'late', epoch: 1, expiresAt: Date.now() + 5000 }) });
  await tick();
  assert.equal(sockets.length, 0);
});
