import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { createPrivateTransferStore } from '../chat/encounters/private-transfer-store.mjs';
import { encodeSelectedReport, FORMAT } from '../chat/encounters/selected-report-wire.mjs';
import { personId, digestOf } from '../chat/encounters/records.mjs';
import { fakeLocks, memStorage, openTab, thread } from './helpers/encounters-env.mjs';

const localThread = 'transfer-test-chat';
const receiver = personId(localThread);
const scope = { sender: 'installation:source', recipient: 'recipient:fixture', epoch: 1 };
const sourceSystem = 'source:fixture';
const source = { system: sourceSystem, encounter: 'source:encounter', revision: 'source:revision' };
const sha = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const content = text => ({ text, digest: digestOf(text) });

async function artifact({ reportId = 'report:fixture', revision = 1, previous = null, text = 'selected original', audience = [scope.recipient] } = {}) {
  const report = { format: FORMAT, id: reportId, revision, previous, source, audience,
    participants: audience.map(id => ({ id, kind: 'human', standing: 'asserted', individualId: null })),
    events: [{ id: 'event:fixture', occ: { source: sourceSystem, id: 'occurrence:fixture', digest: digestOf(text) },
      speaker: scope.recipient, audience, sourceAudience: 'list', standing: 'reported', expression: 'external',
      modality: 'text', outcome: 'received', content: content(text), clock: { domain: 'fixture', position: 1 },
      corrects: null, supersedes: null, derivedFrom: [], causes: [] }], omissions: [] };
  return encodeSelectedReport(report, { recipient: scope.recipient });
}

const digestIn = bytes => JSON.parse(new TextDecoder().decode(bytes)).integrity.digest;
const put = (operationId, bytes, { id = 'report:fixture', revision = 1, previous = null, decision = 'accepted' } = {}) => ({
  operationId, decision, bytes: decision === 'accepted' ? bytes : null,
  item: { id, revision, previous, change: revision === 1 ? 'put' : 'correct', object: { sha256: sha(bytes), byteCount: bytes.length } },
});

async function setup() {
  const storage = memStorage(), locks = fakeLocks();
  let allowed = true;
  const open = () => openTab({ storage, locks });
  const tab = open();
  tab.threads.push(thread(localThread));
  assert.equal((await tab.save()).ok, true);
  return {
    stop() { allowed = false; },
    start: (actor = open()) => createPrivateTransferStore({ mutateLedger: actor.commit.mutateLedger,
      snapshot: actor.store.read, thread: localThread, receiver, scope, sourceSystem, guard: () => allowed }),
  };
}

test('four writers deciding the same operation converge to one stored decision, 20 rounds', async () => {
  const op = put('operation:1', await artifact());
  for (let round = 0; round < 20; round++) {
    const env = await setup();
    const actors = Array.from({ length: 4 }, () => env.start());
    const writes = await Promise.all(actors.map(store => store.settle(op)));
    assert.equal(writes.every(result => result.ok), true);
    assert.equal(writes.filter(result => result.wrote).length, 1);
    const reopened = env.start();
    const seen = reopened.visible();
    assert.equal(seen.result.reports.length, 1);
    assert.equal(seen.result.operations.length, 1);
    assert.equal(seen.current(), true);
    const conflicting = await actors[0].settle({ ...op, decision: 'refused', bytes: null });
    assert.equal(conflicting.code, 'exchange-operation-conflict');
    env.stop();
    assert.equal(seen.current(), false);
    assert.equal(reopened.visible().code, 'exchange-authority');
  }
});

test('a correction continues the held revision and a withdrawal removes it, leaving another report alone', async () => {
  const store = (await setup()).start();
  const bytes = await artifact();
  const other = await artifact({ reportId: 'report:other', text: 'unrelated' });
  assert.equal((await store.settle(put('operation:1', bytes))).ok, true);
  assert.equal((await store.settle(put('operation:2', other, { id: 'report:other' }))).ok, true);
  const fix = await artifact({ revision: 2, previous: digestIn(bytes), text: 'corrected' });
  const view = store.visible();
  assert.equal((await store.settle(put('operation:3', fix, { revision: 2, previous: digestIn(bytes) }))).ok, true);
  assert.equal(view.current(), false, 'an earlier view is stale once anything changes');
  const texts = store.visible().result.reports.map(({ report }) => report.events[0].content.text).sort();
  assert.deepEqual(texts, ['corrected', 'unrelated']);
  const gone = await store.settle({ operationId: 'operation:4', decision: 'withdrawn', bytes: null,
    item: { id: 'report:fixture', revision: 3, previous: digestIn(fix), change: 'tombstone', object: null } });
  assert.equal(gone.ok, true);
  assert.deepEqual(store.visible().result.reports.map(({ report }) => report.id), ['report:other']);
});

test('altered bytes, wrong audience, wrong revision and a repeated id for another report fail closed', async () => {
  const store = (await setup()).start();
  const bytes = await artifact();
  const bad = bytes.slice();
  bad[1] ^= 8;
  assert.equal((await store.settle({ ...put('operation:1', bytes), bytes: bad })).code, 'exchange-unverified-artifact');
  const foreign = await artifact({ audience: ['someone:else'] }).catch(() => null);
  if (foreign) assert.equal((await store.settle(put('operation:2', foreign))).code, 'exchange-unverified-artifact');
  const skipped = await artifact({ revision: 2, previous: digestIn(bytes), text: 'skipped ahead' });
  assert.equal((await store.settle(put('operation:3', skipped, { revision: 2, previous: digestIn(bytes) }))).code, 'exchange-revision-conflict');
  assert.equal((await store.settle({ ...put('operation:4', bytes), decision: 'withdrawn', bytes: null })).code, 'exchange-invalid-operation');
  assert.equal((await store.settle(put('operation:5', bytes))).ok, true);
  const other = await artifact({ reportId: 'report:other' });
  assert.equal((await store.settle(put('operation:5', other, { id: 'report:other' }))).code, 'exchange-operation-conflict');
  assert.equal(store.visible().result.reports.length, 1);
});

test('the same sender cannot be attached to two conversations', async () => {
  const storage = memStorage(), locks = fakeLocks();
  const tab = openTab({ storage, locks });
  tab.threads.push(thread(localThread), thread('transfer-other-chat'));
  assert.equal((await tab.save()).ok, true);
  const make = (name) => createPrivateTransferStore({ mutateLedger: tab.commit.mutateLedger, snapshot: tab.store.read,
    thread: name, receiver: personId(name), scope, sourceSystem, guard: () => true });
  const a = make(localThread), b = make('transfer-other-chat');
  assert.equal((await a.settle(put('operation:1', await artifact()))).ok, true);
  const refused = await b.settle(put('operation:2', await artifact()));
  assert.equal(refused.code, 'exchange-bound-elsewhere');
  assert.equal(b.visible().ok, false);
});
