import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { createManagedRoomAuthority, createManagedRoomRelay, openManagedRoomStore } from '../scripts/managed-room-relay.mjs';

const origin = 'https://receiver.invalid';
const bridgeOrigin = 'https://bridge.invalid';
const scope = { audience: 'fixture-audience', encounter: 'room-encounter', resource: 'plc-room' };
const makeIdentity = (participantId, epoch = 1) => ({ ok: true, participantId, epoch, expires: 9999999999 });
function request(session, operation, fields, requestOrigin = origin) {
  return new Request(origin + '/v1/plc-room', {
    method: 'POST',
    headers: { Origin: requestOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ session, operation, ...fields }),
  });
}

test('checker sends only the selected authority fields and rejects mismatched envelopes', async () => {
  const exact = { ...makeIdentity('guest-first'), ...scope, action: 'room-read' };
  let reply = exact;
  const check = createManagedRoomAuthority({ bridgeOrigin, receiverOrigin: origin, fetchRequest: async (url, init) => {
    assert.equal(url, bridgeOrigin + '/v1/managed-guests/room-check');
    assert.equal(init.headers.Origin, origin);
    assert.deepEqual(JSON.parse(init.body), { session: 'guest-session', ...scope, action: 'room-read' });
    return Response.json(reply);
  } });
  const input = { session: 'guest-session', operation: 'room-read', scope, origin,
    signal: new AbortController().signal };
  assert.equal((await check(input)).participantId, exact.participantId);
  for (const invalid of [{ action: 'asset-read' }, { resource: 'other' }, { participantId: '' }, { epoch: -1 }]) {
    reply = { ...exact, ...invalid };
    assert.equal(await check(input), null);
  }
  assert.equal(await check({ ...input, origin: bridgeOrigin }), null);
});

test('two concurrent relay actors share durable originals, scoped audiences and revocation fences', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'plc-managed-room-'));
  const filename = join(scratch, 'relay.sqlite');
  const first = openManagedRoomStore(filename, scope);
  const second = openManagedRoomStore(filename, scope);
  t.after(async () => {
    first.close();
    second.close();
    await rm(scratch, { recursive: true });
  });
  const identities = new Map([['first-session', makeIdentity('guest-first')],
    ['second-session', makeIdentity('guest-second')]]);
  const authorize = async ({ session }) => identities.get(session);
  let calls = 0;
  let held;
  const agent = { id: 'room-agent', label: 'Room agent', async reply({ text }) {
    calls++;
    if (text === 'hold model result') await new Promise(resolve => { held = resolve; });
    return 'Agent reply';
  } };
  const relay = repository => createManagedRoomRelay({ origin, scope, authorize, repository, agents: [agent] });
  const a = relay(first);
  const b = relay(second);
  const run = (actor, session, operation, fields) => actor(request(session, operation, fields)).then(result => result.json());
  const named = { label: 'Equal display name' };
  await run(a, 'first-session', 'room-join', named);
  await run(a, 'second-session', 'room-join', named);
  await run(b, 'first-session', 'room-join', named);
  await run(b, 'second-session', 'room-join', named);
  assert.equal((await a(request('first-session', 'room-read', { after: 0 }, bridgeOrigin))).status, 403);
  assert.equal((await run(a, 'resident-session', 'room-join', named)).ok, false);
  const attachment = { name: 'private.txt', text: 'Synthetic attachment' };
  const direct = await run(a, 'first-session', 'room-post', { original: 'private-post', text: 'Private', recipients: [], attachment });
  assert.equal((await run(a, 'second-session', 'asset-read', { id: direct.id })).ok, false);
  assert.deepEqual((await run(a, 'first-session', 'asset-read', { id: direct.id })).attachment, attachment);
  for (let round = 0; round < 20; round++) {
    const input = { original: 'parallel-' + round, text: 'Shared', agentId: agent.id };
    const [x, y] = await Promise.all([a, b].map(actor => run(actor, 'first-session', 'room-post', input)));
    assert.equal(x.id, y.id);
    assert.notEqual(x.replay, y.replay);
    assert.equal((await run(b, 'first-session', 'room-post', { ...input, text: 'Changed' })).ok, false);
  }
  assert.equal(calls, 20);
  let cursor = 0;
  const seen = [];
  for (;;) {
    const page = await run(b, 'second-session', 'room-read', { after: cursor });
    assert.deepEqual(page.people.map(person => person.id), ['guest-first', 'guest-second']);
    if (page.cursor === cursor) break;
    cursor = page.cursor;
    seen.push(...page.posts);
  }
  assert.equal(seen.length, 40);
  assert.equal(seen.filter(post => post.kind === 'agent').length, 20);
  assert.ok(seen.every(post => post.kind !== 'agent' || seen.some(parent => parent.id === post.causes[0])));
  const denied = run(a, 'first-session', 'room-post', { original: 'held-model', text: 'hold model result', agentId: agent.id });
  while (!held) await new Promise(resolve => setImmediate(resolve));
  identities.delete('first-session');
  held();
  assert.equal((await denied).ok, false);
  const after = await run(b, 'second-session', 'room-read', { after: cursor });
  assert.deepEqual(after.people.map(person => person.id), ['guest-second']);
  assert.deepEqual(after.posts.map(post => post.kind), ['human']);
  identities.set('replacement', makeIdentity('guest-first', 2));
  assert.equal((await run(b, 'replacement', 'room-join', named)).ok, true);
  assert.deepEqual((await run(b, 'replacement', 'room-read', { after: 0 })).posts, []);
  assert.equal((await run(b, 'replacement', 'asset-read', { id: direct.id })).ok, false);
});
