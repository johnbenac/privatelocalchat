import test from 'node:test';
import assert from 'node:assert/strict';
import { createEncounters, LEDGER_KEY } from '../chat/encounters/encounters.mjs';
import { createMemoryAdapter } from '../chat/vault/vault-db.mjs';
import { createVault } from '../chat/vault/vault.mjs';
import { createAndMigrate, createAppStorage, memoryStorage } from '../chat/vault/vault-store.mjs';
import { fakeLocks, msg, normalizeThread, thread } from './helpers/encounters-env.mjs';

const PASSWORD = 'synthetic vault test';
const CHAT_KEY = 'chatThreads';
const unlock = (adapter) => createVault({ adapter }).unlock(PASSWORD);

function setup(adapter = createMemoryAdapter()) {
  const realLocal = memoryStorage();
  const realSession = memoryStorage();
  let removals = 0;
  const vault = createAppStorage({ realLocal, realSession, onRemoval: () => { removals += 1; } });
  const locks = fakeLocks();
  function actor() {
    const threads = JSON.parse(vault.local.getItem(CHAT_KEY) || '[]').map(normalizeThread);
    const enc = createEncounters({
      vault, storage: vault.local, locks, threads: () => threads, normalizeThread,
      vaultOn: () => vault.active, exclusiveWriter: () => vault.exclusive,
    });
    return { threads, enc };
  }
  function attach(session) {
    const lease = { supported: true, owned: true };
    vault.attach(session, { lease, adapter });
    return lease;
  }
  async function enable() {
    const { session } = await createAndMigrate({ passphrase: PASSWORD, adapter, realLocal, realSession, iterations: 1000 });
    return { session, lease: attach(session) };
  }
  return { actor, vault, realLocal, enable, attach, adapter, removals: () => removals };
}

async function seed({ actor }) {
  const { enc, threads } = actor();
  await enc.init();
  threads.push(thread('before', [msg('first', 'user', 'unencrypted example')]));
  assert.equal((await enc.saveThreads()).ok, true);
  const { encounter } = await enc.facade.openEncounter({ id: 'standalone' });
  const registered = await enc.facade.registerParticipant({ encounter, id: 'p:alone', name: 'Example', kind: 'agent' });
  assert.equal(registered.ok, true);
  return enc.facade.summary();
}

test('conversion, readback, attributed writes and deletion use owner-scoped data', async () => {
  const ctx = setup();
  const before = await seed(ctx);
  const { session } = await ctx.enable();
  const { enc, threads } = ctx.actor();
  assert.equal((await enc.prepare()).ok, true);
  await enc.init();
  assert.deepEqual(enc.facade.summary(), before);
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), null);
  const converted = await session.readChatProjection();
  assert.deepEqual(converted.encounters.map(({ owner }) => owner.type).sort(), ['encounter', 'thread']);
  assert.equal(session.state.kv.has('l/' + LEDGER_KEY), false);

  threads.push(thread('after', [msg('second', 'assistant', 'encrypted example')]));
  assert.equal((await enc.saveThreads()).ok, true);
  const reopened = await unlock(ctx.adapter);
  const projected = await reopened.readChatProjection();
  assert.deepEqual(projected.order, ['before', 'after']);
  assert.ok(projected.encounters.find(({ id }) => id === 'enc:after').value.events);
  assert.equal(enc.facade.project('after').second.expression, 'model');
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), null);
  reopened.lock();

  threads.splice(0, 1);
  assert.equal((await enc.saveThreads()).ok, true);
  assert.equal(ctx.removals() > 0, true);
  const ownerKey = 'c:before';
  assert.equal(session.state.encounters.has('enc:before'), false);
  assert.equal(session.state.keys.has(ownerKey), false);
  await session.compact();
  assert.equal((await ctx.adapter.readLog()).some(({ keyId }) => keyId === ownerKey), false);
  const clean = await unlock(ctx.adapter);
  assert.equal(clean.state.keyRecords.has(ownerKey), false);
  assert.equal(clean.state.encounters.has('enc:before'), false);
  assert.equal(clean.state.encounters.has('enc:after'), true);
  clean.lock();
  assert.equal((await enc.clearAll()).ok, true);
  assert.equal((await session.readChatProjection()).encounters.length, 0);
  assert.equal(session.state.threads.size, 0);
});

test('an interruption after P2 preserves the source and a fresh session settles exactly once', async () => {
  const adapter = createMemoryAdapter();
  const replaceLog = adapter.replaceLog.bind(adapter);
  const ctx = setup(adapter);
  const before = await seed(ctx);
  const raw = ctx.realLocal.getItem(LEDGER_KEY);
  const { session, lease } = await ctx.enable();
  let phases = 0;
  adapter.replaceLog = async (args) => {
    const result = await replaceLog(args);
    if (args.expected && ++phases === 2) {
      lease.owned = false;
      ctx.vault.detach();
    }
    return result;
  };
  assert.equal((await ctx.actor().enc.prepare()).code, 'unknown-outcome');
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), raw);
  session.lock();

  const reopened = await unlock(adapter);
  ctx.attach(reopened);
  const { enc } = ctx.actor();
  assert.equal((await enc.prepare()).ok, true);
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), null);
  assert.deepEqual(enc.facade.summary(), before);
  const settled = await reopened.readChatProjection();
  assert.equal(settled.index.pending, null);
  assert.equal(phases, 3);
  await enc.prepare();
  assert.equal((await reopened.readChatProjection()).index.revision, settled.index.revision);
});

test('an edited source is preserved after conversion and is never silently merged', async () => {
  const ctx = setup();
  await seed(ctx);
  await ctx.enable();
  const remove = ctx.realLocal.removeItem;
  ctx.realLocal.removeItem = () => { throw new Error('simulated interruption before cleanup'); };
  assert.equal((await ctx.actor().enc.prepare()).ok, false);
  ctx.realLocal.removeItem = remove;
  const changed = JSON.parse(ctx.realLocal.getItem(LEDGER_KEY));
  changed.rev += 1;
  ctx.realLocal.setItem(LEDGER_KEY, JSON.stringify(changed));
  const outcome = await ctx.actor().enc.prepare();
  assert.equal(outcome.code, 'legacy-source-changed');
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), JSON.stringify(changed));
});

test('four overlapping controllers preserve distinct writes and reject a stale edit, 20 repeats', { timeout: 40000 }, async () => {
  for (let repeat = 0; repeat < 20; repeat += 1) {
    const ctx = setup();
    const { session } = await ctx.enable();
    const actors = Array.from({ length: 4 }, () => ctx.actor());
    for (const [i, actor] of actors.entries()) {
      await actor.enc.init();
      actor.threads.push(thread('parallel-' + i, [msg('record-' + i, 'user', 'text-' + i)]));
    }
    const writes = await Promise.all(actors.map(({ enc }) => enc.saveThreads()));
    assert.ok(writes.every(({ ok, conflicts }) => ok && conflicts.length === 0));
    const stored = await session.readChatProjection();
    assert.equal(stored.threads.length, 4);
    assert.equal(stored.encounters.length, 4);
    assert.equal(new Set(stored.encounters.map(({ id }) => id)).size, 4);
    assert.equal(stored.index.pending, null);
    assert.equal(ctx.realLocal.getItem(LEDGER_KEY), null);

    const edits = [ctx.actor(), ctx.actor()];
    for (const [i, actor] of edits.entries()) {
      await actor.enc.init();
      actor.threads[0].messages[0].content = 'same-message-edit-' + i;
    }
    const outcomes = await Promise.all(edits.map(({ enc }) => enc.saveThreads()));
    assert.deepEqual(outcomes.map(({ conflicts }) => conflicts.length).sort(), [0, 1]);
    const replay = await unlock(ctx.adapter);
    assert.equal(replay.damaged.length, 0);
    assert.equal(replay.state.threads.size, 4);
    assert.equal(replay.state.encounters.size, 4);
    replay.lock();
  }
});

test('portable restore writes stable transcript and occurrence IDs through the plain and typed writers', async () => {
  const { projectPortableEncounters } = await import('../chat/encounters/portable-encounters.mjs');
  const source = setup();
  await seed(source);
  const origin = source.actor();
  const records = projectPortableEncounters(origin.enc.snapshot().ledger, origin.threads, { includeStandalone: true });
  for (const encrypted of [false, true]) {
    const target = setup();
    if (encrypted) await target.enable();
    const { enc } = target.actor();
    await enc.init();
    const restored = await enc.commit.restorePortable(origin.threads, records);
    assert.equal(restored.ok, true, restored.message);
    assert.deepEqual(restored.addedThreads.map(value => value.id), ['before']);
    const reload = target.actor();
    const actual = projectPortableEncounters(reload.enc.snapshot().ledger, reload.threads, { includeStandalone: true });
    assert.deepEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(records)));
    const retry = await reload.enc.commit.restorePortable(origin.threads, records);
    assert.equal(retry.ok, true, retry.message);
    assert.equal(retry.wrote, false);
  }
});

test('four concurrent portable restores settle once in both storage modes, 20 repeats', async () => {
  const { projectPortableEncounters } = await import('../chat/encounters/portable-encounters.mjs');
  const source = setup();
  await seed(source);
  const origin = source.actor();
  const records = projectPortableEncounters(origin.enc.snapshot().ledger, origin.threads, { includeStandalone: true });
  for (const encrypted of [false, true]) {
    for (let repeat = 0; repeat < 20; repeat++) {
      const target = setup();
      if (encrypted) await target.enable();
      const actors = Array.from({ length: 4 }, () => target.actor().enc);
      await Promise.all(actors.map(actor => actor.init()));
      const results = await Promise.all(actors.map(actor => actor.commit.restorePortable(origin.threads, records)));
      assert.equal(results.every(result => result.ok), true, JSON.stringify(results.map(({ code }) => code)));
      assert.equal(results.filter(result => result.wrote).length, 1);
      const reload = target.actor();
      assert.deepEqual(reload.threads.map(value => value.id), ['before']);
      assert.deepEqual(Object.keys(reload.enc.snapshot().ledger.events), Object.keys(records.events));
    }
  }
});

test('portable restore recovers an interrupted typed commit at either write boundary, 20 repeats', async () => {
  const { projectPortableEncounters } = await import('../chat/encounters/portable-encounters.mjs');
  const source = setup();
  await seed(source);
  const origin = source.actor();
  const records = projectPortableEncounters(origin.enc.snapshot().ledger, origin.threads, { includeStandalone: true });
  const characters = JSON.stringify({ format: 1, rev: 1, records: [] });
  const planCharacters = before => ({ ok: true, nextRaw: characters, added: before === characters ? 0 : 1 });
  for (const cut of [1, 2]) {
    for (let repeat = 0; repeat < 20; repeat++) {
      const adapter = createMemoryAdapter();
      const replaceLog = adapter.replaceLog.bind(adapter);
      const target = setup(adapter);
      const { session, lease } = await target.enable();
      const { enc } = target.actor();
      await enc.init();
      let phases = 0;
      adapter.replaceLog = async args => {
        const result = await replaceLog(args);
        if (args.expected && ++phases === cut) {
          lease.owned = false;
          target.vault.detach();
        }
        return result;
      };
      const interrupted = await enc.commit.restorePortable(origin.threads, records, { planCharacters });
      assert.equal(interrupted.ok, false);
      session.lock();
      adapter.replaceLog = replaceLog;
      const reopened = await unlock(adapter);
      target.attach(reopened);
      const recovered = target.actor().enc;
      assert.equal((await recovered.prepare()).ok, true);
      await recovered.init();
      assert.equal(reopened.state.kv.get('l/plc.characters.v1'), cut === 1 ? undefined : characters);
      const retry = await recovered.commit.restorePortable(origin.threads, records, { planCharacters });
      assert.equal(retry.ok, true, retry.message);
      assert.equal(retry.wrote, cut === 1);
      const view = await reopened.readChatProjection();
      assert.deepEqual(view.order, ['before']);
      assert.equal(view.index.pending, null);
      assert.equal(reopened.state.kv.get('l/plc.characters.v1'), characters);
      assert.equal(view.encounters.length, 2);
      reopened.lock();
    }
  }
});
