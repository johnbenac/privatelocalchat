import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createExperienceExchangeStore } from '../chat/encounters/experience-exchange-store.mjs';
import { createEncounters } from '../chat/encounters/encounters.mjs';
import { encodeSelectedReport, FORMAT } from '../chat/encounters/selected-report-wire.mjs';
import { personId, digestOf, emptyLedger, ensureEncounter } from '../chat/encounters/records.mjs';
import { createMemoryAdapter } from '../chat/vault/vault-db.mjs';
import { createVault } from '../chat/vault/vault.mjs';
import { createAndMigrate, createAppStorage, memoryStorage } from '../chat/vault/vault-store.mjs';
import { fakeLocks, memStorage, normalizeThread, openTab, thread } from './helpers/encounters-env.mjs';
import { startBroker } from './helpers/preset-crash-broker.mjs';

const localThread = 'mailbox-test-chat';
const receiver = personId(localThread);
const scope = { stream: 'selected:mailbox', publisher: 'publisher:fixture', recipient: 'recipient:fixture', epoch: 1 };
const sourceSystem = 'source:fixture';
const source = { system: sourceSystem, encounter: 'source:encounter', revision: 'source:revision' };
const sha256 = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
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

function operation(position, bytes, { reportId = 'report:fixture', revision = 1, previous = null, decision = 'accepted', epoch = 1 } = {}) {
  const kind = bytes === null ? 'tombstone' : 'put';
  const entry = { format: 'cosmoshot/experience-exchange/1', ...scope, epoch, operationId: 'operation:' + position,
    position, kind, reportId, revision, previous, object: bytes === null ? null : { sha256: sha256(bytes), byteCount: bytes.length },
    inReplyTo: null };
  const tuple = [entry.format, entry.stream, entry.publisher, entry.recipient, epoch, entry.operationId, position,
    kind, reportId, revision, previous, bytes === null ? null : [entry.object.sha256, entry.object.byteCount], null];
  const receipt = { kind: 'storage-receipt', operationId: entry.operationId, position, fingerprint: digestOf(JSON.stringify(tuple)) };
  return { entry, receipt, bytes: decision === 'accepted' ? bytes : null, decision };
}

function confirmation({ receipt, decision }) {
  return { receipt, outcome: { ...receipt, kind: 'receiver-decision', ok: true, decision },
    checkpoint: { scope, position: receipt.position } };
}

async function setup() {
  const storage = memStorage(), locks = fakeLocks();
  let allowed = true;
  const open = () => openTab({ storage, locks });
  const tab = open();
  tab.threads.push(thread(localThread));
  assert.equal((await tab.save()).ok, true);
  return {
    tab, stop() { allowed = false; },
    start: (actor = open()) => createExperienceExchangeStore({ mutateLedger: actor.commit.mutateLedger,
      snapshot: actor.store.read, thread: localThread, receiver, scope, sourceSystem, guard: () => allowed }),
  };
}

test('concurrent settlement and lost caller acknowledgement converge after reopen, 20 rounds', async () => {
  const original = operation(1, await artifact());
  for (let round = 0; round < 20; round++) {
    const env = await setup();
    const actors = Array.from({ length: 4 }, () => env.start());
    // All actors submit the original before any caller records service acknowledgement.
    const writes = await Promise.all(actors.map(store => store.settle(original)));
    assert.equal(writes.every(result => result.ok), true);
    assert.equal(writes.filter(result => result.wrote).length, 1);
    assert.equal(writes[0].result.pending.receipt.fingerprint, original.receipt.fingerprint);
    assert.equal(writes[0].result.reports.length, 0);
    const recovered = env.start();
    const pending = await recovered.read();
    assert.equal(pending.result.checkpoint.position, 0);
    assert.equal(pending.result.pending.report.events[0].content.text, 'selected original');
    assert.equal(pending.result.pending.previous, null);
    const acknowledgements = await Promise.all(actors.map(store => store.confirm(confirmation(original))));
    assert.equal(acknowledgements.every(result => result.ok), true);
    assert.equal(acknowledgements.filter(result => result.wrote).length, 1);
    const available = recovered.visible();
    assert.equal(available.result.checkpoint.position, 1);
    assert.equal(available.result.reports.length, 1);
    assert.equal(available.current(), true);
    env.stop();
    assert.equal(available.current(), false);
    assert.equal(recovered.visible().code, 'exchange-authority');
    assert.equal((await recovered.read()).ok, false);
  }
});

test('correction and tombstone invalidate the exact report without disturbing another source', async () => {
  const store = (await setup()).start();
  const bytes = await artifact();
  const digest = JSON.parse(new TextDecoder().decode(bytes)).integrity.digest;
  const otherBytes = await artifact({ reportId: 'report:other', text: 'unrelated' });
  const original = operation(1, bytes);
  const unrelated = operation(2, otherBytes, { reportId: 'report:other' });
  for (const item of [original, unrelated]) {
    assert.equal((await store.settle(item)).ok, true);
    assert.equal((await store.confirm(confirmation(item))).ok, true);
  }
  const current = store.visible();
  const correctionBytes = await artifact({ revision: 2, previous: digest, text: 'corrected' });
  const correction = operation(3, correctionBytes, { revision: 2, previous: digest });
  const staged = await store.settle(correction);
  assert.equal(staged.result.pending.previous.digest, digest);
  assert.equal(current.current(), false);
  assert.deepEqual(staged.result.reports.map(({ report }) => report.id), ['report:other']);
  const committed = await store.confirm(confirmation(correction));
  assert.deepEqual(committed.result.reports.map(({ report }) => report.events[0].content.text), ['unrelated', 'corrected']);
  const prior = JSON.parse(new TextDecoder().decode(correctionBytes)).integrity.digest;
  const tombstone = operation(4, null, { revision: 3, previous: prior, decision: 'withdrawn' });
  assert.equal((await store.settle(tombstone)).ok, true);
  assert.equal((await store.confirm(confirmation(tombstone))).result.reports.length, 1);
});

test('changed scope, altered bytes, out-of-order cursor and unverified outcomes fail closed', async () => {
  const store = (await setup()).start();
  const bytes = await artifact();
  const first = operation(1, bytes);
  const changed = bytes.slice();
  changed[1] ^= 8;
  assert.equal((await store.settle({ ...first, bytes: changed })).code, 'exchange-unverified-artifact');
  assert.equal((await store.settle(operation(1, bytes, { epoch: 2 }))).code, 'exchange-invalid-operation');
  assert.equal((await store.settle(operation(2, bytes))).code, 'exchange-order');
  const broad = operation(1, await artifact({ audience: [scope.recipient, 'foreign'] }));
  assert.equal((await store.settle(broad)).code, 'exchange-unverified-artifact');
  assert.equal((await store.settle(first)).ok, true);
  const wrong = confirmation(first);
  wrong.checkpoint.position++;
  assert.equal((await store.confirm(wrong)).code, 'exchange-unconfirmed');
  const withdrawn = await store.withdrawPending(first.receipt);
  assert.equal(withdrawn.result.pending.decision, 'withdrawn');
  assert.equal(withdrawn.result.pending.report, null);
  assert.equal((await store.confirm(confirmation(first))).code, 'exchange-operation-conflict');
  assert.equal((await store.confirm(confirmation({ ...first, decision: 'withdrawn' }))).result.reports.length, 0);
});

test('vault seals the mailbox with its chat, recovers the pending effect, and destroys the key with the owner', async () => {
  const adapter = createMemoryAdapter(), realLocal = memoryStorage(), realSession = memoryStorage();
  const passphrase = 'synthetic mailbox vault test';
  const vault = createAppStorage({ realLocal, realSession });
  const lease = { supported: true, owned: true };
  const locks = fakeLocks();
  function actor() {
    const threads = JSON.parse(vault.local.getItem('chatThreads') || '[]').map(normalizeThread);
    const encounters = createEncounters({ vault, storage: vault.local, locks, threads: () => threads, normalizeThread,
      vaultOn: () => vault.active, exclusiveWriter: () => vault.exclusive });
    const store = createExperienceExchangeStore({ mutateLedger: encounters.commit.mutateLedger,
      snapshot: encounters.snapshot, thread: localThread, receiver, scope, sourceSystem, guard: () => true });
    return { threads, encounters, store };
  }
  const { session } = await createAndMigrate({ passphrase, adapter, realLocal, realSession, iterations: 1000 });
  vault.attach(session, { lease, adapter });
  const first = actor();
  await first.encounters.init();
  first.threads.push(thread(localThread));
  assert.equal((await first.encounters.saveThreads()).ok, true);
  const original = operation(1, await artifact());
  assert.equal((await first.store.settle(original)).ok, true);
  assert.equal(realLocal.getItem('plc.encounters.v1'), null);
  assert.doesNotMatch(JSON.stringify(await adapter.readLog()), /selected original|operation:1/);
  session.lock();
  vault.detach();
  assert.equal(first.store.visible().ok, false);

  const reopened = await createVault({ adapter }).unlock(passphrase);
  vault.attach(reopened, { lease, adapter });
  const current = actor();
  assert.equal((await current.encounters.prepare()).ok, true);
  await current.encounters.init();
  const pending = await current.store.read();
  assert.equal(pending.result.pending.receipt.operationId, 'operation:1');
  assert.equal(pending.result.reports.length, 0);
  assert.equal((await current.store.confirm(confirmation(original))).result.reports.length, 1);
  current.threads.splice(0);
  assert.equal((await current.encounters.saveThreads()).ok, true);
  assert.equal(current.store.visible().ok, false);
  await reopened.compact();
  assert.equal((await adapter.readLog()).some(({ keyId }) => keyId === 'c:' + localThread), false);
  reopened.lock();
});

const actorPath = fileURLToPath(new URL('./helpers/encounters-crash-actor.mjs', import.meta.url));

function launch(config) {
  const child = spawn(process.execPath, [actorPath, JSON.stringify(config)], { stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout });
  let errors = '';
  const seen = [];
  child.stderr.on('data', chunk => { errors += chunk; });
  lines.on('line', line => seen.push(JSON.parse(line)));
  const exit = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal, errors })));
  async function message(type) {
    for (let attempt = 0; attempt < 400; attempt++) {
      const found = seen.find(row => row.t === type);
      if (found) return found;
      if (child.exitCode !== null || child.signalCode !== null) assert.fail('Actor exited: ' + errors);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail('Timed out waiting for ' + type + ': ' + errors);
  }
  return { child, message, exit, go: () => child.stdin.write('go\n') };
}

test('SIGKILL after the atomic local write settles one exact effect on reopen, 20 rounds', async () => {
  const original = operation(1, await artifact());
  for (let round = 0; round < 20; round++) {
    const dir = await mkdtemp(join(process.env.PLC_CRASH_SCRATCH_ROOT || tmpdir(), 'plc-mailbox-crash-'));
    const socket = join(dir, 'b.sock');
    const ledger = emptyLedger();
    ensureEncounter(ledger, localThread);
    await writeFile(join(dir, 'chatThreads'), JSON.stringify([thread(localThread)]));
    const ledgerPath = join(dir, 'plc.encounters.v1');
    await writeFile(ledgerPath, JSON.stringify(ledger));
    const broker = await startBroker(socket);
    const base = { dir, socket, storage: 'atomic', locks: 'broker' };
    const op = { thread: localThread, receiver, scope, sourceSystem,
      operation: { ...original, bytes: Buffer.from(original.bytes).toString('base64url') },
      confirmation: confirmation(original) };
    const actors = [];
    try {
      const victim = launch({ ...base, role: 'mailbox-victim', op: { ...op, kind: 'mailbox-settle' },
        killAt: 'renamed:plc.encounters.v1' });
      actors.push(victim);
      await victim.message('ready');
      victim.go();
      await victim.message('phase');
      victim.child.kill('SIGKILL');
      assert.equal((await victim.exit).signal, 'SIGKILL');

      const recovering = launch({ ...base, role: 'mailbox-recovery', op: { ...op, kind: 'mailbox-recover' } });
      actors.push(recovering);
      await recovering.message('ready');
      recovering.go();
      const r = await recovering.message('result');
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(r.result.checkpoint.position, 1);
      assert.equal(r.result.pending, null);
      assert.equal(r.result.reports.length, 1);
      const actual = JSON.parse(await readFile(ledgerPath, 'utf8'));
      const [mailbox] = Object.values(actual.encounters['enc:' + localThread].privateExperienceExchange);
      assert.equal(mailbox.operations.length, 1);
      assert.equal(mailbox.operations[0].receipt.fingerprint, original.receipt.fingerprint);
      assert.equal(mailbox.latest[0].report.events[0].content.text, 'selected original');
    } finally {
      for (const actor of actors) if (actor.child.exitCode === null && actor.child.signalCode === null) actor.child.kill('SIGKILL');
      await Promise.all(actors.map(actor => actor.exit));
      await broker.close();
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test('one mailbox scope binds to one local conversation and receiver even when attachments race', async () => {
  const env = await setup();
  const otherThread = 'second-mailbox-chat';
  env.tab.threads.push(thread(otherThread));
  assert.equal((await env.tab.save()).ok, true);
  const first = env.start(env.tab);
  const second = createExperienceExchangeStore({
    mutateLedger: env.tab.commit.mutateLedger, snapshot: env.tab.store.read,
    thread: otherThread, receiver: personId(otherThread), scope, sourceSystem, guard: () => true,
  });
  const both = await Promise.all([first.bind(), second.bind()]);
  assert.equal(both.filter(result => result.ok && result.wrote).length, 1);
  assert.equal(both.filter(result => result.code === 'exchange-bound-elsewhere').length, 1);
  const winner = both[0].ok ? first : second;
  const refused = both[0].ok ? second : first;
  assert.equal((await winner.bind()).wrote, false);
  assert.equal((await refused.read()).code, 'exchange-bound-elsewhere');
});
