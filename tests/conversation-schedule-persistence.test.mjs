// Tests the exact scheduled-reply receipt shape against the app's encounter facade.
// Plain: four OS processes compete in a shared scratch store during each crash,
// then a fresh fifth process retries. The broker models Web Locks, the files
// model atomically replaced localStorage and its coordination database.
// Vault: four tab actors share the real encrypted projection and replay it cold.
// Invariants: no acknowledged loss or duplicate occurrence, no
// changed bytes or widened audience, no torn reads, and recovery releases the lock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createEncounters } from '../chat/encounters/encounters.mjs';
import { addParticipant, emptyLedger, ensureEncounter, personId, tupleDigest } from '../chat/encounters/records.mjs';
import { createMemoryAdapter } from '../chat/vault/vault-db.mjs';
import { createVault } from '../chat/vault/vault.mjs';
import { createAndMigrate, createAppStorage, memoryStorage } from '../chat/vault/vault-store.mjs';
import { fakeLocks, msg, normalizeThread, thread } from './helpers/encounters-env.mjs';
import { startBroker } from './helpers/preset-crash-broker.mjs';

const REPEATS = 20;
const THREAD = 't1';
const HUMAN = personId(THREAD);
const CHAT = 'chatThreads';
const LEDGER = 'plc.encounters.v1';
const SOURCE = 'plc:conversation-queue';
const ACTOR = fileURLToPath(new URL('./helpers/encounters-crash-actor.mjs', import.meta.url));
const PASS = 'synthetic scheduled reply durability fixture';
const PARTICIPANTS = [
  { id: 'p:alpha', kind: 'agent', name: 'Alpha', individualId: 'individual:alpha' },
  { id: 'p:beta', kind: 'agent', name: 'Beta', individualId: 'individual:beta' },
  { id: 'p:excluded', kind: 'agent', name: 'Excluded', individualId: 'individual:excluded' }
];

const ok = result => { assert.equal(result.ok, true, JSON.stringify(result)); return result; };
const initialThread = () => thread(THREAD, [msg('seed', 'user', 'A synthetic prompt')]);

function scheduled(run, turn, participant, outcome = 'complete') {
  return {
    thread: THREAD, speaker: participant.id, expression: 'model', modality: 'text',
    transcript: false, role: 'assistant', text: 'Synthetic text for turn ' + turn, outcome,
    audience: [participant.id, HUMAN], runtime: 'Local ' + participant.name + ' revision ' + turn,
    authority: 'none', observed: false, standing: 'recorded',
    occurrence: { source: SOURCE, id: run + ':' + turn }
  };
}

function assertDurable(ledger, expected) {
  const events = Object.values(ledger.events).filter(event => event.occ.source === SOURCE);
  assert.equal(events.length, expected.length);
  assert.equal(new Set(events.map(event => event.occ.id)).size, expected.length);
  for (const spec of expected) {
    const event = events.find(candidate => candidate.occ.id === spec.occurrence.id);
    assert.ok(event, spec.occurrence.id + ' is durable');
    const speaker = PARTICIPANTS.find(participant => participant.id === spec.speaker);
    assert.equal(event.speaker, speaker.id);
    assert.equal(ledger.participants[speaker.id].individualId, speaker.individualId);
    assert.equal(event.expression, 'model');
    assert.equal(event.modality, 'text');
    assert.equal(event.outcome, spec.outcome);
    assert.equal(event.inTranscript, false);
    assert.equal(event.message, null);
    assert.equal(event.content.text, spec.text);
    assert.equal(event.runtime.label, spec.runtime);
    assert.equal(event.authority, 'none');
    assert.equal(event.observed, false);
    assert.deepEqual([...event.audience.participants].sort(), [...spec.audience].sort());
  }
}

const storedFile = (dir, key) => path.join(dir, encodeURIComponent(key));
const read = (dir, key) => JSON.parse(fs.readFileSync(storedFile(dir, key), 'utf8'));

function startActor(base, spec, phase, kind = 'scheduled') {
  const child = spawn(process.execPath, [ACTOR, JSON.stringify({
    ...base, role: randomUUID(), op: { kind, spec }, killAt: phase
  })], { detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const messages = [];
  let stderr = '', exited = false;
  createInterface({ input: child.stdout }).on('line', line => messages.push(JSON.parse(line)));
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exit = new Promise(resolve => child.once('close', (code, signal) => {
    exited = true;
    resolve({ code, signal });
  }));
  return {
    pid: child.pid, exit,
    get exited() { return exited; },
    get diagnostics() { return stderr + JSON.stringify(messages); },
    find: kind => messages.find(message => message.t === kind),
    go: () => child.stdin.write('go\n'),
    kill() {
      if (exited) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
  };
}

async function waitFor(check, why, diagnostics = () => '') {
  const until = Date.now() + 12000;
  while (!check()) {
    if (Date.now() >= until) assert.fail(why + ': ' + diagnostics());
    await sleep(4);
  }
}

async function waitForActors(actors, event) {
  await waitFor(() => actors.every(actor => actor.find(event) || actor.exited),
    'actors did not reach ' + event, () => actors.map(actor => actor.diagnostics).join('\n'));
  for (const actor of actors) assert.ok(actor.find(event), actor.diagnostics);
}

function seed(dir) {
  const transcript = JSON.stringify([initialThread()]);
  fs.writeFileSync(storedFile(dir, CHAT), transcript);
  const ledger = emptyLedger();
  ok(ensureEncounter(ledger, THREAD));
  for (const participant of PARTICIPANTS) ok(addParticipant(ledger, { thread: THREAD }, participant));
  fs.writeFileSync(storedFile(dir, LEDGER), JSON.stringify(ledger));
  return transcript;
}

function preparedParticipant(name, current = true) {
  const individualId = 'individual:' + name;
  return { thread: THREAD, kind: 'agent', name, individualId, current,
    id: 'p:prepared:' + tupleDigest('plc-prepared', THREAD, individualId) };
}

function assertParticipantDurability(ledger, expected) {
  const participants = Object.values(ledger.participants).filter(item => item.id.startsWith('p:prepared:'));
  assert.equal(participants.length, expected.length);
  for (const spec of expected) {
    const found = participants.find(item => item.id === spec.id);
    assert.equal(found?.individualId, spec.individualId);
    assert.equal(found.name, spec.name);
    assert.equal(found.kind, 'agent');
  }
}

async function plainRound(cut, survives, kind = 'scheduled') {
  const root = process.env.PLC_CRASH_SCRATCH_ROOT || os.tmpdir();
  const dir = fs.mkdtempSync(path.join(root, 'plc-t442-queue-'));
  const socket = path.join(dir, 'b.sock');
  const actors = [];
  let broker, reader;
  try {
    const transcript = seed(dir);
    broker = await startBroker(socket);
    let reads = 0, torn = 0;
    reader = setInterval(() => {
      for (const key of [CHAT, LEDGER]) {
        try { read(dir, key); reads++; } catch { torn++; }
      }
    }, 1);
    const base = { dir, socket, storage: 'atomic', locks: 'broker' };
    const run = randomUUID();
    const registration = kind === 'prepared-participant';
    const victimSpec = registration ? preparedParticipant('victim') : scheduled(run, 1, PARTICIPANTS[0]);
    const second = registration ? preparedParticipant('second') : scheduled(run, 2, PARTICIPANTS[0]);
    const third = registration ? preparedParticipant('third') : scheduled(run, 3, PARTICIPANTS[1], 'length');
    const stale = registration ? [preparedParticipant('stale', false)] : [];
    const assertState = registration ? assertParticipantDurability : assertDurable;
    const victim = startActor(base, victimSpec, cut, kind);
    const writers = [second, second, third, ...stale].map(spec => startActor(base, spec, undefined, kind));
    actors.push(victim, ...writers);
    await waitForActors(actors, 'ready');
    victim.go();
    await waitForActors([victim], 'phase');
    assert.equal(victim.find('phase').name, cut);
    assert.equal(broker.holderPid(), victim.pid);
    writers.forEach(actor => actor.go());
    await waitFor(() => broker.queued() >= writers.length, 'all writers should queue behind the victim');
    assert.equal(read(dir, 'coord.json').state, 'open');

    victim.kill();
    await waitFor(() => victim.exited, 'victim must die promptly');
    assert.deepEqual(await victim.exit, { code: null, signal: 'SIGKILL' });
    assert.equal(victim.find('result'), undefined);
    await waitForActors(writers, 'result');
    for (const actor of writers.slice(0, 3)) ok(actor.find('result'));
    if (registration) {
      assert.equal(writers[3].find('result').ok, false);
      assert.equal(writers[3].find('result').code, 'authority');
    }
    assert.equal(writers.filter(actor => actor.find('result').duplicate).length, 1);
    await waitFor(() => writers.every(actor => actor.exited), 'survivors did not finish');
    for (const actor of writers) assert.deepEqual(await actor.exit, { code: 0, signal: null });
    assert.ok(broker.events.some(event => event.kind === 'free' && event.pid === victim.pid && event.cause === 'disconnect'));
    assert.equal(read(dir, 'coord.json').state, 'stable');
    assert.equal(fs.readFileSync(storedFile(dir, CHAT), 'utf8'), transcript);
    assertState(read(dir, LEDGER), survives ? [victimSpec, second, third] : [second, third]);

    const retry = startActor(base, victimSpec, undefined, kind);
    actors.push(retry);
    await waitForActors([retry], 'ready');
    retry.go();
    await waitForActors([retry], 'result');
    assert.equal(Boolean(ok(retry.find('result')).duplicate), survives);
    await waitFor(() => retry.exited, 'retry did not finish');
    assert.deepEqual(await retry.exit, { code: 0, signal: null });
    assert.equal(read(dir, 'coord.json').state, 'stable');
    assert.equal(fs.readFileSync(storedFile(dir, CHAT), 'utf8'), transcript);
    assertState(read(dir, LEDGER), [victimSpec, second, third]);
    assert.ok(reads > 0);
    assert.equal(torn, 0);
  } finally {
    clearInterval(reader);
    for (const actor of actors) actor.kill();
    await Promise.all(actors.map(actor => actor.exit));
    await broker?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

for (const [cut, survives] of [['tmp:' + LEDGER, false], ['renamed:' + LEDGER, true]]) {
  test(`plain scheduled receipts survive 20 four-process races with SIGKILL at ${cut}`, { timeout: 180000 }, async () => {
    for (let round = 0; round < REPEATS; round++) await plainRound(cut, survives);
  });
  test(`plain prepared registrations survive 20 five-process races with SIGKILL at ${cut}`, { timeout: 180000 }, async () => {
    for (let round = 0; round < REPEATS; round++) await plainRound(cut, survives, 'prepared-participant');
  });
}

async function vaultRound() {
  const adapter = createMemoryAdapter();
  const realLocal = memoryStorage(), realSession = memoryStorage();
  const app = createAppStorage({ realLocal, realSession });
  const locks = fakeLocks();
  const { session } = await createAndMigrate({
    passphrase: PASS, adapter, realLocal, realSession, iterations: 1000
  });
  app.attach(session, { lease: { supported: true, owned: true }, adapter });
  async function open() {
    const threads = JSON.parse(app.local.getItem(CHAT) || '[]').map(normalizeThread);
    const encounters = createEncounters({
      vault: app, storage: app.local, locks, threads: () => threads, normalizeThread,
      vaultOn: () => app.active, exclusiveWriter: () => app.exclusive
    });
    ok(await encounters.prepare());
    await encounters.init();
    return { threads, encounters };
  }
  const seedActor = await open();
  seedActor.threads.push(initialThread());
  ok(await seedActor.encounters.saveThreads());
  for (const participant of PARTICIPANTS) ok(await seedActor.encounters.facade.registerParticipant({ thread: THREAD, ...participant }));
  const transcript = JSON.stringify((await session.readChatProjection()).threads);
  const actors = await Promise.all(Array.from({ length: 4 }, open));
  const alice = preparedParticipant('first');
  const bob = preparedParticipant('second');
  const stale = preparedParticipant('stale', false);
  const registrations = await Promise.all(actors.map(({ encounters }, index) => {
    const spec = [alice, alice, bob, stale][index];
    return encounters.facade.registerParticipant(spec, { guard: () => spec.current });
  }));
  registrations.slice(0, 3).forEach(ok);
  assert.equal(registrations.filter(result => result.existing).length, 1);
  assert.equal(registrations[3].code, 'authority');
  const run = randomUUID();
  const first = scheduled(run, 1, PARTICIPANTS[0]);
  const second = scheduled(run, 2, PARTICIPANTS[1], 'length');
  const specs = [first, second, first, second];
  const receipts = await Promise.all(actors.map(({ encounters }, index) => encounters.facade.receive(specs[index])));
  for (const receipt of receipts) ok(receipt);
  assert.equal(receipts.filter(receipt => receipt.duplicate).length, 2);

  assert.equal(realLocal.getItem(CHAT), null);
  assert.equal(realLocal.getItem(LEDGER), null);
  session.lock();
  const reopened = await createVault({ adapter }).unlock(PASS);
  try {
    const projection = await reopened.readChatProjection();
    const ledger = projection.encounters.find(entry => entry.id === 'enc:t1');
    assert.ok(ledger);
    assert.equal(JSON.stringify(projection.threads), transcript);
    assertDurable(ledger.value, [first, second]);
    assertParticipantDurability(ledger.value, [alice, bob]);
  } finally {
    reopened.lock();
  }
}

test('vault registrations and receipts remain scoped and deduplicated after 20 four-actor cold replays', { timeout: 60000 }, async () => {
  for (let round = 0; round < REPEATS; round++) await vaultRound();
});
