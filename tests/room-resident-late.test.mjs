// T2660: controlled own-host HTTP, scripted speech, and an accelerated reply clock.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createHttpTransport } from '../chat/channel/http-transport.mjs';
import { digestOf } from '../chat/encounters/records.mjs';
import { createManagedRoomRelay, openManagedRoomStore } from '../scripts/managed-room-relay.mjs';
import { createResidentAgent, messageIdFor, ownHostContinuity } from '../scripts/room-resident/resident.mjs';
import { startFakeHost } from './helpers/mind-fake-host.mjs';

test('a process-bound own-host witness becomes invalid on abrupt exit', { skip: process.platform !== 'linux' }, async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  await once(child, 'spawn');
  const continuous = ownHostContinuity(child.pid);
  assert.equal(continuous(), true);
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
  assert.equal(continuous(), false);
});

test('scoped late checks preserve the original delivery without redelivery or duplicate room writes', { timeout: 20000 }, async t => {
  const scratch = await mkdtemp(join(process.env.PLC_TEST_SCRATCH || tmpdir(), 'plc-t2660-'));
  const host = await startFakeHost({ origin: 'http://room.invalid' });
  const listener = host.server;
  const scope = { audience: 'fixture-audience', encounter: 'enc:late-reply', resource: 'plc-room' };
  const database = join(scratch, 'room.sqlite');
  const stores = [openManagedRoomStore(database, scope), openManagedRoomStore(database, scope)];
  const origin = 'https://receiver.invalid';
  let clock = 10000;
  let waitMs;
  const transport = createHttpTransport({ url: host.url, pollMs: 50, doc: null });
  const agent = createResidentAgent({
    id: 'resident-slot', label: 'Ada', resident: { individualId: 'individual:fake-1' },
    encounter: scope.encounter, participant: { id: 'p:room-1' }, address: host.address, replyWaitMs: 75000,
  }, {
    transport, continuousHost: () => host.server === listener,
    now: () => clock,
    timers: { set: (fn, ms) => { waitMs = ms; return setImmediate(fn); }, clear: clearImmediate },
  });
  t.after(async () => {
    agent.close();
    for (const store of stores) store.close();
    await host.close();
    await rm(scratch, { recursive: true });
  });
  let revoked = false;
  const actors = stores.map(repository => createManagedRoomRelay({
    origin, scope, repository, agents: [agent],
    authorize: async ({ session }) => {
      if (session === 'author' && revoked) return null;
      return { ok: true, participantId: session, epoch: 1, expires: 9999999999 };
    },
  }));
  const run = async (actor, session, operation, fields) => (await actor(new Request(origin + '/v1/plc-room', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ session, operation, ...fields }),
  }))).json();
  for (const person of ['author', 'recipient', 'outsider']) {
    assert.equal((await run(actors[0], person, 'room-join', { label: person })).ok, true);
  }
  const post = n => ({ original: 'original-' + n, text: 'A fixture message.', agentId: agent.id, recipients: ['recipient'] });
  const submit = (actor, input) => run(actor, 'author', 'room-post', input);
  const check = (actor, input) => submit(actor, { ...input, checkReply: true });
  const words = 'Delivered exactly.\nTwo lines.';
  const receiptFor = id => ({ occId: 'occ-' + id, digest: digestOf(words) });

  // Two connections to the same WAL database, 20 distinct causes, four concurrent checks
  // and a concurrent read in each round. A reader sees zero or one complete attributed reply.
  let after = 0;
  for (let n = 0; n < 20; n++) {
    const input = post(n);
    const sent = await submit(actors[0], input);
    assert.equal(sent.agentState, 'pending');
    assert.equal(waitMs, 75000);
    const id = messageIdFor(sent.id, scope.encounter);
    clock += 802000;
    assert.equal((await check(actors[0], input)).agentState, 'pending');
    if (n === 0) {
      assert.equal((await run(actors[1], 'outsider', 'room-post', { ...input, checkReply: true })).ok, false);
      host.say(id, words, { ...receiptFor(id), occId: 'wrong-' + id, speaker: 'individual:wrong' });
      host.say(id, words, { ...receiptFor(id), occId: 'corrupt-' + id, digest: digestOf('different') });
      assert.equal((await check(actors[0], input)).agentState, 'pending');
    }
    host.say(id, words, receiptFor(id));
    const [snapshot, ...checks] = await Promise.all([
      run(actors[1], 'recipient', 'room-read', { after }),
      ...[0, 1, 0, 1].map(index => check(actors[index], input)),
    ]);
    const early = snapshot.posts.filter(row => row.causes?.includes(sent.id));
    assert.ok(early.length <= 1 && early.every(row => row.text === words && row.hostReceipt?.messageId === id));
    assert.ok(checks.every(result => result.agentState === 'recorded'));
    const visible = await run(actors[1], 'recipient', 'room-read', { after });
    assert.equal(visible.posts.filter(row => row.causes?.includes(sent.id)).length, 1);
    after = visible.cursor;
    assert.equal(host.log.filter(frame => frame.kind === 'message' && frame.id === id).length, 1);

    const db = new DatabaseSync(database, { readOnly: true });
    try {
      const rows = db.prepare('SELECT payload, audience FROM posts WHERE original = ?').all(sent.id);
      assert.equal(rows.length, 1);
      const reply = JSON.parse(rows[0].payload);
      assert.equal(reply.text, words);
      assert.deepEqual(reply.event.causes, [sent.id]);
      assert.deepEqual(JSON.parse(rows[0].audience), [['author', 1], ['recipient', 1]]);
      assert.deepEqual(reply.hostReceipt, {
        messageId: id, messageDigest: digestOf(input.text), states: host.known.get(id).states, replyId: 'reply-occ-' + id,
        replyStatus: 'completed', speaker: 'individual:fake-1', occurrence: { source: 'host:fake', id: 'occ-' + id, digest: digestOf(words) },
      });
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    } finally {
      db.close();
    }
  }
  assert.equal((await run(actors[1], 'outsider', 'room-read', { after: 0 })).posts.length, 0);

  const expiry = post('expiry');
  const expiring = await submit(actors[0], expiry);
  assert.equal(expiring.agentState, 'pending');
  clock += 899999;
  assert.equal((await check(actors[0], expiry)).agentState, 'pending');
  clock++;
  assert.equal((await check(actors[1], expiry)).agentState, 'expired');
  const expiryId = messageIdFor(expiring.id, scope.encounter);
  host.say(expiryId, words, receiptFor(expiryId));
  assert.equal((await check(actors[0], expiry)).agentState, 'expired');
  assert.equal(host.received.filter(frame => frame.id === expiryId).length, 1);

  const refused = post('refusal');
  assert.equal((await submit(actors[0], refused)).agentState, 'pending');
  host.setMode('status-refuses-not-admitted');
  assert.equal((await check(actors[1], refused)).agentState, 'window-refused');
  host.setMode('ok');

  const lost = post('restart');
  const waiting = await submit(actors[0], lost);
  assert.equal(waiting.agentState, 'pending');
  revoked = true;
  assert.equal((await check(actors[1], lost)).ok, false, 'the current grant is required');
  revoked = false;
  await host.stop();
  await host.start();
  const restartId = messageIdFor(waiting.id, scope.encounter);
  host.say(restartId, words, receiptFor(restartId));
  assert.equal((await check(actors[1], lost)).agentState, 'window-unknown');
  assert.equal(host.received.filter(frame => frame.id === restartId).length, 1);
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM posts WHERE author = ?').get('agent:' + agent.id).n, 20);
  } finally {
    db.close();
  }
});
