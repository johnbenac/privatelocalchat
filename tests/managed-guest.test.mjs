import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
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
      if (path === 'join') return response({ ok: true, participantId: 'guest', session: 'memory-only', epoch: 3 });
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

test('keeps receipts separate and renders only the original-bound public reply', async () => {
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const fingerprint = digest(['echo', 'first']);
  const h = digest(['platform/hosted-encounter/1', 'wire-profile', 'guest', 'room', 3, first, fingerprint]);
  const native = [h.slice(0, 8), h.slice(8, 12), '8' + h.slice(13, 16),
    '8' + h.slice(17, 20), h.slice(20, 32)].join('-');
  const f = fixture();
  const guest = await joinManagedGuest({ ...profile, wireProfileId: 'wire-profile' },
    { bearer, receiverOrigin, fetchRequest: f.fetchRequest });
  await guest.work(first, 'first');
  const denied = [];
  const wrong = guest.subscribe(first, frame => denied.push(frame));
  await tick();
  send(f.streams[0], { ok: true, state: 'terminal', result: { id: 'another-original' },
    progress: { id: 'another-original', state: 'recorded', pending: false, states: ['exposed'] } });
  assert.equal((await wrong).state, 'unavailable');
  assert.deepEqual(denied, []);
  const received = [];
  const stream = guest.subscribe(first, frame => received.push(frame));
  await tick();
  send(f.streams[1], { ok: true, state: 'terminal',
    result: { id: native, state: 'recorded', pending: true, states: ['accepted','delivered'] },
    progress: { id: native, state: 'recorded', pending: true, states: ['accepted','delivered'] } },
  { ok: true, state: 'terminal', result: { id: native },
    progress: { id: native, state: 'recorded', pending: false, states: ['accepted','delivered','exposed'],
      replies: [
        { kind: 'reply', id: 'related', encounter: 'room', expression: 'said', causes: [native],
          audience: { kind: 'encounter' }, delivered: 'The public reply.' },
        { kind: 'reply', id: 'other', encounter: 'room', expression: 'said', causes: ['resident-two'],
          audience: { kind: 'encounter' }, delivered: 'Ignored unrelated reply.' },
        { kind: 'reply', id: 'wrong-room', encounter: 'another-room', expression: 'said', causes: [native],
          audience: { kind: 'encounter' }, delivered: 'Ignored wrong room.' },
      ],
    },
  });
  assert.equal((await stream).pending,false);
  assert.deepEqual(received[0].receipts,['accepted','delivered']);
  assert.deepEqual(received[1].receipts,['accepted','delivered','exposed']);
  assert.deepEqual(received[1].replies.map(reply => reply.text),['The public reply.']);
});

test('pagehide aborts an in-flight join before a session can mount', async () => {
  const { mountManagedGuestRoom } = await import('../chat/channel/managed-guest-ui.mjs');
  const calls = [];
  const page = new EventTarget();
  const element = () => ({ setAttribute() {}, append() {}, replaceChildren() {} });
  page.document = { createElement: element };
  page.location = { origin: receiverOrigin, pathname: '/', search: '', hash: '#invite=' + bearer };
  page.history = { replaceState() {} };
  page.fetch = (url, options) => {
    calls.push(options);
    return new Promise((resolve,reject) => options.signal.addEventListener('abort', () =>
      reject(options.signal.reason), { once: true }));
  };
  const mounted = mountManagedGuestRoom(element(), profile, page);
  page.dispatchEvent(new Event('pagehide'));
  assert.equal(await mounted, undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, true);
});
