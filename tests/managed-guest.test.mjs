import assert from 'node:assert/strict';
import test from 'node:test';
import { consumeManagedGuestInvitation, joinManagedGuest } from '../chat/channel/managed-guest.mjs';

const receiverOrigin = 'https://receiver.invalid';
const profile = { receiverOrigin, bridgeOrigin: 'https://bridge.invalid', audience: 'fixture',
  encounter: 'room', resource: 'room-text', actions: ['read', 'work'] };
const bearer = 'a'.repeat(64);
const first = 'request-0001';
const second = 'request-0002';
const encoder = new TextEncoder();
const response = body => Response.json(body);

function fixture() {
  const calls = [];
  const streams = [];
  return {
    calls, streams,
    fetchRequest(url, options) {
      const path = new URL(url).pathname.split('/').pop();
      const request = { path, options, body: JSON.parse(options.body) };
      calls.push(request);
      if (path === 'join') return response({ ok: true, participantId: 'guest', session: 'memory-only' });
      if (path === 'subscribe') {
        const body = new ReadableStream({ start(controller) { streams.push(controller); } });
        return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } });
      }
      return response({ ok: true, state: 'terminal', result: { text: 'received' } });
    },
  };
}
function send(controller, ...frames) {
  const lines = frames.map(frame => JSON.stringify(frame)).join('\n') + '\n';
  controller.enqueue(encoder.encode(lines));
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('consumes a single hex invitation and removes it before use', () => {
  const replaced = [];
  const history = { state: null, replaceState: (...args) => replaced.push(args) };
  const location = { pathname: '/join', search: '', hash: '#invite=' + bearer };
  assert.equal(consumeManagedGuestInvitation(location, history), bearer);
  assert.deepEqual(replaced, [[null, '', '/join']]);
  assert.equal(consumeManagedGuestInvitation({ ...location, hash: location.hash + '&invite=' + bearer }, history), null);
  assert.equal(replaced.length, 2);
});

test('requires the locally selected HTTPS receiver origin and keeps authority in the closure', async () => {
  const f = fixture();
  assert.equal((await joinManagedGuest(profile, { bearer, receiverOrigin: 'https://other.invalid',
    fetchRequest: f.fetchRequest })).ok, false);
  assert.deepEqual(f.calls, []);
  const guest = await joinManagedGuest(profile, { bearer, receiverOrigin, fetchRequest: f.fetchRequest });
  assert.equal(guest.participantId, 'guest');
  assert.equal(Object.hasOwn(guest, 'session'), false);
  assert.equal(await guest.work(first, 'first').then(frame => frame.text), 'received');
  assert.deepEqual(f.calls.map(({ body }) => body), [
    { audience: 'fixture', encounter: 'room', resource: 'room-text', bearer, actions: ['read','work'] },
    { audience: 'fixture', encounter: 'room', resource: 'room-text', id: first, text: 'first', session: 'memory-only' },
  ]);
  assert.ok(f.calls.every(({ options }) => options.method === 'POST' && options.redirect === 'error' &&
    options.credentials === 'omit' && options.cache === 'no-store' && options.referrerPolicy === 'no-referrer'));
  guest.close();
  assert.equal((await guest.read(first)).state, 'closed');
});

test('replacing and leaving subscriptions fences queued frames in twenty runs', async () => {
  for (let round = 0; round < 20; round++) {
    const f = fixture();
    const guest = await joinManagedGuest(profile, { bearer, receiverOrigin, fetchRequest: f.fetchRequest });
    const observed = [];
    const old = guest.subscribe(first, value => observed.push(['original', value.state]));
    await tick();
    send(f.streams[0], { ok: true, state: 'queued' });
    const replacement = guest.subscribe(second, value => observed.push(['replacement', value.state]));
    await tick();
    assert.equal((await old).state, 'closed');
    assert.equal(f.calls[1].options.signal.aborted, true);
    send(f.streams[1], { ok: true, state: 'uncertain' });
    await tick();
    guest.close();
    await tick();
    assert.equal(f.calls[2].options.signal.aborted, true);
    assert.deepEqual(observed, [['replacement', 'uncertain']]);
    assert.equal((await replacement).state, 'closed');
  }
});

test('supports original-ID reopen and discards all frames after a refusal', async () => {
  const f = fixture();
  const guest = await joinManagedGuest(profile, { bearer, receiverOrigin, fetchRequest: f.fetchRequest });
  const original = guest.subscribe(first, () => {});
  await tick();
  f.streams[0].close();
  assert.equal((await original).state, 'stream-ended');
  await guest.reconnect();
  const observed = [];
  const reopened = guest.subscribe(first, value => observed.push(value));
  await tick();
  send(f.streams[1], { ok: false, state: 'revoked' },
    { ok: true, state: 'terminal', result: { text: 'must not appear' } });
  assert.equal((await reopened).state, 'revoked');
  assert.deepEqual(observed, [{ ok: false, state: 'revoked' }]);
  assert.deepEqual(f.calls.filter(({ path }) => path === 'subscribe').map(({ body }) => body.id), [first,first]);
});
