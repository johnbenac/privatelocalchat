import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createExperienceMailboxClient } from '../chat/encounters/experience-mailbox-client.mjs';
import { emptyLedger, ensureEncounter, recordEvent, encounterId, personId } from '../chat/encounters/records.mjs';
import { exportSelectedReport } from '../chat/encounters/selected-report.mjs';
import { readSelectedReport } from '../chat/encounters/selected-report-wire.mjs';

const origin = 'http://127.0.0.1:7654';
const digest = value => 'sha256:' + createHash('sha256').update(value).digest('hex');
const recipient = personId('selected');
const wireScope = {stream: 'scope:one/private', publisher: 'publisher:test', recipient, epoch: 1};
const cursor = position => ({scope: wireScope, position});

function pair(entry) {
  const fingerprint = digest(JSON.stringify([
    entry.format, entry.stream, entry.publisher, entry.recipient, entry.epoch,
    entry.operationId, entry.position, entry.kind, entry.reportId, entry.revision, entry.previous,
    entry.object && [entry.object.sha256, entry.object.byteCount],
    entry.inReplyTo && [entry.inReplyTo.stream, entry.inReplyTo.operationId, entry.inReplyTo.fingerprint],
  ]));
  return {entry, receipt: {kind: 'storage-receipt', operationId: entry.operationId, position: entry.position, fingerprint}};
}

async function fixture() {
  const ledger = emptyLedger();
  const encounter = encounterId('selected');
  ensureEncounter(ledger, 'selected');
  recordEvent(ledger, {
    encounter, speaker: recipient, occurrence: {source: 'test:fixture', id: 'event:1'},
    standing: 'recorded', expression: 'person', modality: 'text', text: 'Local fixture',
  });
  const {bytes} = await exportSelectedReport(ledger, {encounterId: encounter, recipientIds: [recipient]});
  const {report} = await readSelectedReport(bytes, {recipient});
  const original = pair({
    format: 'cosmoshot/experience-exchange/1', ...wireScope,
    operationId: 'op:1', position: 1, kind: 'put', reportId: report.id, revision: report.revision,
    previous: report.previous, object: {sha256: digest(bytes), byteCount: bytes.length}, inReplyTo: null,
  });
  const tombstone = pair({
    ...original.entry, operationId: 'op:2', position: 2, kind: 'tombstone',
    revision: 2, previous: report.integrity.digest, object: null,
  });
  const scope = {...wireScope, sourceSystem: report.source.system};
  return {original, tombstone, bytes, report, scope};
}

function client(scope, action) {
  const calls = [];
  const adapter = createExperienceMailboxClient({
    origin, scope, bearer: 'local-test-capability',
    fetchImpl: async (url, init) => {
      assert.equal(init.method, 'POST');
      assert.equal(init.headers.Authorization, 'Bearer local-test-capability');
      assert.equal(init.credentials, 'omit');
      assert.equal(init.redirect, 'error');
      assert.match(url, /^http:\/\/127\.0\.0\.1:7654\/experience-exchange\/v1\/streams\/scope%3Aone%2Fprivate\/\w+$/);
      const name = url.split('/').at(-1), body = JSON.parse(init.body);
      calls.push({name, body});
      return action(name, body);
    },
  });
  return {adapter, calls};
}

const binary = bytes => new Response(bytes, {headers: {'Content-Type': 'application/octet-stream'}});
const resultFor = (pair, decision) => ({...pair.receipt, ok: true, kind: 'receiver-decision', decision});

test('native selected mailbox verifies bytes before accepting, then reconciles and checkpoints exact original receipt', async () => {
  const {original, report, scope, bytes} = await fixture();
  const {adapter, calls} = client(scope, (name, body) => {
    if (name === 'open') return Response.json({checkpoint: cursor(0), entries: [original]});
    assert.deepEqual(body.receipt, original.receipt);
    if (name === 'read') return binary(bytes);
    if (name === 'admit') {
      assert.equal(body.bytesVerified, digest(bytes));
      return Response.json(resultFor(original, 'accepted'));
    }
    if (name === 'reconcile') return Response.json(resultFor(original, 'accepted'));
    return Response.json(cursor(1));
  });
  const opened = await adapter.open({checkpoint: cursor(0)});
  const [entry] = opened.entries;
  await assert.rejects(adapter.admit(entry, {decision: 'accepted', verified: {}}), {code: 'artifact-unverified'});
  const read = await adapter.read(entry);
  assert.deepEqual(read.bytes, bytes);
  assert.deepEqual(read.report, report);
  assert.equal((await adapter.admit(entry, {decision: 'accepted', verified: read.verified})).decision, 'accepted');
  assert.deepEqual(await adapter.reconcile(entry), resultFor(original, 'accepted'));
  assert.deepEqual(await adapter.checkpoint(entry), cursor(1));
  assert.deepEqual(calls.map(({name}) => name), ['open', 'read', 'admit', 'reconcile', 'checkpoint']);
});

test('native selected mailbox refuses invalid fingerprint, scope, changed artifact and typed refusal', async () => {
  const {original, scope, bytes} = await fixture();
  const altered = Uint8Array.from(bytes);
  altered[0] ^= 1;
  const {adapter, calls} = client(scope, name => name === 'read' ? binary(altered) :
    Response.json({code: 'scope-refused'}, {status: 404}));
  await assert.rejects(adapter.read({...original, receipt: {...original.receipt, fingerprint: digest('else')}}),
    {code: 'receipt-integrity'});
  await assert.rejects(adapter.read({...original, entry: {...original.entry, recipient: 'someone-else'}}),
    {code: 'invalid-response'});
  assert.equal(calls.length, 0);
  await assert.rejects(adapter.read(original), {code: 'artifact-integrity'});
  await assert.rejects(adapter.open(), {code: 'scope-refused', status: 404});
});

test('native selected mailbox reads bounded snapshots without manufacturing unavailable decisions', async () => {
  const {original, scope, tombstone} = await fixture();
  const snapshot = {kind: 'scoped-snapshot', scope: wireScope, version: 5, position: 2, checkpoint: 1,
    observedAt: Date.now(), entries: [
      {...original, available: false, outcome: resultFor(original, 'accepted')},
      {...tombstone, available: false, outcome: null},
    ]};
  const {adapter} = client(scope, name => name === 'resnapshot' ? Response.json(snapshot) :
    Response.json({...tombstone.receipt, kind: 'receiver-outcome-unconfirmed'}));
  assert.deepEqual(await adapter.resnapshot(), snapshot);
  assert.equal((await adapter.reconcile(tombstone)).kind, 'receiver-outcome-unconfirmed');
  snapshot.entries[0].available = true;
  await assert.rejects(adapter.resnapshot(), {code: 'invalid-response'});
  await assert.rejects(adapter.read(tombstone), {code: 'artifact-withdrawn'});
});

test('receiver persists the explicit local decision before remote admission and recovers the original checkpoint', async () => {
  const { createExperienceExchangeReceiver } = await import('../chat/encounters/experience-exchange-receiver.mjs');
  const {original, bytes, report} = await fixture();
  const state = {checkpoint: cursor(0), pending: null, reports: [], frontiers: []};
  const trace = [];
  let remote = null;
  let first = true;
  const store = {
    read: async () => ({ ok: true, result: state }),
    settle: async value => {
      assert.deepEqual(value.bytes, bytes);
      trace.push('local');
      state.pending = { ...original, decision: value.decision };
      return { ok: true, result: state };
    },
    confirm: async ({ receipt, outcome, checkpoint }) => {
      assert.deepEqual(receipt, original.receipt);
      assert.equal(outcome.decision, 'accepted');
      trace.push('settle');
      state.checkpoint = checkpoint;
      state.pending = null;
      return { ok: true, result: state };
    },
  };
  const bridge = {
    open: async ({ checkpoint }) => { assert.deepEqual(checkpoint, cursor(0)); return { entries: [original] }; },
    read: async () => ({ bytes, report }),
    reconcile: async () => remote ?? { kind: 'receiver-outcome-unconfirmed' },
    admit: async () => {
      assert.ok(state.pending);
      trace.push('remote');
      remote = resultFor(original, 'accepted');
      if (first) { first = false; throw Error('lost response'); }
      return remote;
    },
    checkpoint: async () => { trace.push('checkpoint'); return cursor(1); },
  };
  const receiver = createExperienceExchangeReceiver({ bridge, store, scope: wireScope });
  const review = await receiver.preview();
  assert.equal(review.report.id, report.id);
  assert.deepEqual(trace, []);
  await assert.rejects(receiver.decide(review, 'accepted'), /lost response/);
  assert.deepEqual(trace, ['local', 'remote']);
  const recovered = await createExperienceExchangeReceiver({ bridge, store, scope: wireScope }).recover();
  assert.deepEqual(recovered.checkpoint, cursor(1));
  assert.deepEqual(trace, ['local', 'remote', 'checkpoint', 'settle']);
});
