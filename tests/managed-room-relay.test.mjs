import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
  let reservations = 0;
  const paid = {
    id: 'paid-agent', label: 'Sponsored agent',
    async reserve() { reservations++; return { ok: false, code: 'allowance-exhausted' }; },
    async reply() { assert.fail('A refused reservation must never dispatch'); },
  };
  const relay = repository => createManagedRoomRelay({ origin, scope, authorize, repository, agents: [agent, paid] });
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
  const paidPost = { original: 'paid-original', text: 'Cannot spend past the allowance', recipients: [], agentId: paid.id };
  assert.equal((await run(a, 'first-session', 'room-post', paidPost)).agentState, 'unconfirmed');
  assert.equal((await run(b, 'first-session', 'room-post', paidPost)).agentState, 'unconfirmed');
  assert.equal(reservations, 1);
  const attachment = { name: 'private.txt', text: 'Synthetic attachment' };
  const direct = await run(a, 'first-session', 'room-post', { original: 'private-post', text: 'Private', recipients: [], attachment });
  assert.equal((await run(a, 'second-session', 'asset-read', { id: direct.id })).state, 'asset_unavailable');
  const absent = { original: 'declined-audience', text: 'Keep to the selected audience', recipients: ['not-present'] };
  assert.equal((await run(a, 'first-session', 'room-post', absent)).state, 'audience_changed');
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

test('twenty abrupt writer exits preserve committed originals and omit uncommitted rows', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'plc-managed-room-crash-'));
  t.after(() => rm(scratch, { recursive: true }));
  const filename = join(scratch, 'relay.sqlite');
  const identity = makeIdentity('guest-first');
  const writer = `
    import { DatabaseSync } from 'node:sqlite';
    import { openManagedRoomStore } from ${JSON.stringify(new URL('../scripts/managed-room-relay.mjs', import.meta.url).href)};
    const { filename, scope, identity, original } = JSON.parse(process.argv[1]);
    const repo = openManagedRoomStore(filename, scope);
    const seeded = repo.join(identity, 'Recovery witness');
    const post = repo.post(identity, { original, text: 'Durable request' }, []);
    if (!seeded || !post) process.exit(2);
    const interrupted = new DatabaseSync(filename);
    interrupted.exec("BEGIN IMMEDIATE; UPDATE posts SET payload = '{}' WHERE room IS NOT NULL");
    process.kill(process.pid, 'SIGKILL');
  `;
  for (let repeat = 0; repeat < 20; repeat++) {
    const original = 'recovery-' + repeat;
    const child = spawnSync(process.execPath,
      ['--input-type=module', '-e', writer, JSON.stringify({ filename, scope, identity, original })]);
    assert.equal(child.signal, 'SIGKILL', child.stderr.toString());
    const reopened = openManagedRoomStore(filename, scope);
    try {
      assert.equal(reopened.read(identity, 0).posts.length, Math.min(repeat + 1, 12));
      assert.equal(reopened.read(identity, 0).posts[0].text, 'Durable request');
      assert.equal(reopened.post(identity, { original, text: 'Durable request' }, []).replay, true);
      assert.equal(reopened.post(identity, { original, text: 'Changed' }, []).state, 'original_conflict');
    } finally { reopened.close(); }
  }
});
