// T1666: a tab that holds the Web Lock can still READ a stale value (WebKit: another tab's write reaches this tab's storage a few milliseconds later), so a compare-and-swap
// against that same stale read passes and the write overwrites the previous tab's save. Found by the first real macOS WebKit run of tests/e2e/character-concurrency.e2e.mjs
// (4, 8 and 16 tabs saving at the same moment lost one save in most rounds). The plain path of chat/characters/write-scope.mjs now proves the view fresh against a durable record
// (chat/encounters/coordination.mjs) before it decides anything.
//
// The tabs here share one backing store but each sees another tab's write only after a number of its own reads (the lag): the way WebKit behaves. They share one lock (the Web Lock).
// Invariants, stated first (the repository's `concurrency` skill), checked after every round:
//   F1 every intended save is acknowledged exactly once and its record is stored (no lost update, even when a tab reads stale values);
//   F2 the stored revision and record count equal the number of intended saves;
//   F3 ids and admission ids are unique, the stored text is always whole;
//   F4 a view that cannot be proven fresh is REFUSED (nothing written), never trusted.
// The control runs the same rounds with a scope whose freshness check always says yes (the behaviour before the fix): it must lose saves, or these tests prove nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { createCharacterStore, createMemoryLocks } from '../chat/characters/character-store.mjs';
import { createCharacterWriteScope } from '../chat/characters/write-scope.mjs';
import { createCoordination, memoryBackend } from '../chat/encounters/coordination.mjs';

const KEY = 'plc.characters.v1';
const bundleText = readFileSync(new URL('./fixtures/characters/examples/minimal.bundle.json', import.meta.url), 'utf8');
const turn = () => new Promise((r) => setImmediate(r));
const idleVault = () => ({ active: false, readOnly: false, exclusive: false, blocked: [], held: [] });

/** The browser's storage as one tab sees it: shared backing, but another tab's write is seen only after `lag` of this tab's own reads. Its own writes are seen at once. */
function backing() { return { map: new Map(), version: 0 }; }
function tab(shared, lagOf) {
  let seenVersion = 0, seenValue = null, lagLeft = 0;
  const s = {
    reads: 0,
    getItem(k) {
      s.reads += 1;
      if (s.lostReplyNext && s.justWrote) { s.lostReplyNext = false; s.justWrote = false; throw new Error('read failed after the write'); }
      if (shared.version > seenVersion && lagLeft === 0 && s.pending === undefined) { s.pending = lagOf(); lagLeft = s.pending; }
      if (shared.version > seenVersion) { if (lagLeft > 0) { lagLeft -= 1; return seenValue; } seenVersion = shared.version; seenValue = shared.map.has(k) ? shared.map.get(k) : null; s.pending = undefined; }
      return seenValue;
    },
    setItem(k, v) { if (s.failWriteNext) { s.failWriteNext = false; const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; } shared.map.set(k, String(v)); shared.version += 1; s.justWrote = true; seenVersion = shared.version; seenValue = String(v); s.pending = undefined; lagLeft = 0; },
  };
  return s;
}
const realCoordination = (storage, backend) => createCoordination({ backend, keys: [KEY], read: (k) => storage.getItem(k), freshMs: 400 });
// the behaviour before the fix: the Web Lock only (every freshness question answered "yes", nothing recorded)
const lockOnly = () => ({ acquire: async () => ({ ok: true }), begin: async () => ({ ok: true }), beforeWrite: async () => ({ ok: true }), ack: async () => ({ ok: true }), resolve: async () => ({ ok: true }), forget: async () => true });

async function round({ tabs, opsPer, lag, control }) {
  const shared = backing(); const backendOfAll = memoryBackend(); const locks = createMemoryLocks();
  const members = Array.from({ length: tabs }, () => {
    const storage = tab(shared, lag);
    const coordination = control ? lockOnly() : realCoordination(storage, backendOfAll);
    const scope = createCharacterWriteScope({ storage, vault: idleVault(), withWriteMode: undefined, key: KEY, coordination });
    return { storage, store: createCharacterStore({ storage, key: KEY, locks, crypto: webcrypto, runWriteScope: scope, waitMs: 30000 }) };
  });
  const preps = await Promise.all(members.flatMap((m) => Array.from({ length: opsPer }, async () => { const p = await m.store.prepare({ text: bundleText }); assert.equal(p.ok, true); return { m, preparation: p.preparation }; })));
  const acked = []; let refused = 0;
  await Promise.all(preps.map(async ({ m, preparation }, i) => {
    for (let attempt = 0; attempt < 400; attempt++) {
      if ((i + attempt) % 2 === 0) await turn();
      const out = await m.store.commit(preparation);
      if (out.ok) { acked.push({ out, admissionId: preparation.admissionId }); return; }
      refused += 1;
      assert.ok(['unreadable', 'write-refused', 'busy', 'unconfirmed', 'changed'].includes(out.code), 'only a retryable refusal is expected: ' + JSON.stringify(out));
    }
    assert.fail('an intended save was never acknowledged');
  }));
  const state = JSON.parse(shared.map.get(KEY));
  return { state, acked, total: tabs * opsPer, refused };
}
function invariants({ state, acked, total }, label) {
  assert.equal(acked.length, total, label + ' F1 every intended save acknowledged exactly once');
  assert.equal(new Set(acked.map((a) => a.admissionId)).size, total, label + ' F1 one acknowledgement per preparation');
  assert.equal(state.records.length, total, label + ' F2 no lost update, no duplicate');
  assert.equal(state.revision, total, label + ' F2 one revision per save');
  assert.equal(new Set(state.records.map((r) => r.individualId)).size, total, label + ' F3 unique ids');
  for (const a of acked) { const rec = state.records.find((r) => r.individualId === a.out.individualId); assert.ok(rec, label + ' F1 an acknowledged save is stored'); assert.deepEqual(rec.admissions, [a.admissionId], label + ' F3'); }
}

test('a tab that reads the previous save a few reads late does not overwrite it: both saves are stored', async () => {
  const r = await round({ tabs: 2, opsPer: 1, lag: () => 6, control: false });
  invariants(r, 'two tabs');
});

test('control: the same two tabs with only the lock (before the fix) LOSE a save, so the test above can fail', async () => {
  let lost = 0;
  for (let i = 0; i < 5; i++) {
    const shared = backing(); const locks = createMemoryLocks();
    const members = [0, 1].map(() => { const storage = tab(shared, () => 6); const scope = createCharacterWriteScope({ storage, vault: idleVault(), key: KEY, coordination: lockOnly() }); return createCharacterStore({ storage, key: KEY, locks, crypto: webcrypto, runWriteScope: scope, waitMs: 30000 }); });
    const preps = await Promise.all(members.map(async (store) => ({ store, preparation: (await store.prepare({ text: bundleText })).preparation })));
    for (const { store, preparation } of preps) await store.commit(preparation);
    if (JSON.parse(shared.map.get(KEY)).records.length < 2) lost += 1;
  }
  assert.ok(lost >= 1, 'with the lock alone and a lagging read a save is lost (' + lost + ' of 5)');
});

test('a view that never catches up is refused with stale-view and nothing is written (F4)', async () => {
  const shared = backing(); const backend = memoryBackend();
  const a = tab(shared, () => 0); const b = tab(shared, () => 1e9); // b never sees a's write
  const locks = createMemoryLocks();
  const mk = (storage) => createCharacterStore({ storage, key: KEY, locks, crypto: webcrypto, waitMs: 30000, runWriteScope: createCharacterWriteScope({ storage, vault: idleVault(), key: KEY, coordination: createCoordination({ backend, keys: [KEY], read: (k) => storage.getItem(k), freshMs: 60 }) }) });
  const sa = mk(a), sb = mk(b);
  const pa = (await sa.prepare({ text: bundleText })).preparation; assert.equal((await sa.commit(pa)).ok, true);
  const before = shared.map.get(KEY); const sets = shared.version;
  const pb = (await sb.prepare({ text: bundleText })).preparation; const out = await sb.commit(pb);
  assert.equal(out.ok, false, 'the stale tab did not report success');
  assert.equal(shared.map.get(KEY), before, 'nothing was overwritten'); assert.equal(shared.version, sets, 'and nothing was written');
});

test('the plain path refuses without a freshness record: it never falls back to the unproven compare-and-swap', async () => {
  const storage = tab(backing(), () => 0);
  const scope = createCharacterWriteScope({ storage, vault: idleVault(), key: KEY });
  const store = createCharacterStore({ storage, key: KEY, locks: createMemoryLocks(), crypto: webcrypto, runWriteScope: scope });
  const out = await store.commit((await store.prepare({ text: bundleText })).preparation);
  assert.equal(out.ok, false); assert.equal(out.code, 'no-freshness', 'refused at the first read for want of a record, and said plainly'); assert.equal(storage.getItem(KEY), null);
});

test('concurrency: 20 repeats of 3 tabs x 2 saves with random read lag and a shared lock: all invariants hold', async () => {
  let refusals = 0;
  for (let i = 0; i < 20; i++) { const r = await round({ tabs: 3, opsPer: 2, lag: () => 1 + ((i * 7) % 9), control: false }); invariants(r, 'round ' + i); refusals += r.refused; }
  assert.ok(refusals >= 0);
});

test('control: the same 20 rounds with the lock alone lose saves (the invariants can fail)', async () => {
  let lostRounds = 0;
  for (let i = 0; i < 20; i++) {
    const shared = backing(); const locks = createMemoryLocks();
    const stores = Array.from({ length: 3 }, () => { const storage = tab(shared, () => 1 + ((i * 7) % 9)); return createCharacterStore({ storage, key: KEY, locks, crypto: webcrypto, waitMs: 30000, runWriteScope: createCharacterWriteScope({ storage, vault: idleVault(), key: KEY, coordination: lockOnly() }) }); });
    const preps = await Promise.all(stores.flatMap((st) => Array.from({ length: 2 }, async () => ({ st, p: (await st.prepare({ text: bundleText })).preparation }))));
    await Promise.all(preps.map(async ({ st, p }) => { for (let a = 0; a < 50; a++) { const out = await st.commit(p); if (out.ok) return; await turn(); } }));
    if (JSON.parse(shared.map.get(KEY)).records.length < 6) lostRounds += 1;
  }
  assert.ok(lostRounds >= 1, 'without the freshness proof a lagging read loses saves (' + lostRounds + ' of 20 rounds)');
});

test('"Erase everything" also deletes the two freshness databases, so nothing stale is left behind after localStorage.clear()', () => {
  const src = readFileSync(new URL('../chat/lock/lock.mjs', import.meta.url), 'utf8');
  assert.match(src, /localStorage\.clear\(\);.*for \(const name of \[[^\]]*'plc-characters-coord'[^\]]*'plc-encounters-coord'[^\]]*\]\).*indexedDB\.deleteDatabase\(name\)/s, 'the erase path deletes plc-characters-coord and plc-encounters-coord');
});

test('the page gives the scope a freshness record from IndexedDB (a database of its own) and the erase path knows its name', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /createCoordination\(\{ backend: idbBackend\(globalThis\.indexedDB, \{ name: 'plc-characters-coord', requireUseWitness: true \}\), keys: \[CHARACTERS_KEY\]/, 'a coordination over its own database');
  assert.match(html, /coordination: characterCoordination \}\)/, 'handed to the write scope');
});

test('a failed write closes its record (nothing stays open), so the next tab does not have to settle it', async () => {
  const shared = backing(); const backend = memoryBackend(); const storage = tab(shared, () => 0);
  const coord = realCoordination(storage, backend);
  const store = createCharacterStore({ storage, key: KEY, locks: createMemoryLocks(), crypto: webcrypto, waitMs: 30000, runWriteScope: createCharacterWriteScope({ storage, vault: idleVault(), key: KEY, coordination: coord }) });
  const preparation = (await store.prepare({ text: bundleText })).preparation;
  storage.failWriteNext = true;
  assert.equal((await store.commit(preparation)).ok, false);
  assert.equal(coord.openOp(), null, 'the record was rolled back and is stable again');
  assert.equal((await store.commit(preparation)).ok, true, 'and the same preparation then saves');
});

test('an earlier tab that stopped between writing and acknowledging is settled by the next tab, which then saves its own record', async () => {
  const shared = backing(); const backend = memoryBackend(); const locks = createMemoryLocks();
  const mk = () => { const storage = tab(shared, () => 0); return { storage, store: createCharacterStore({ storage, key: KEY, locks, crypto: webcrypto, waitMs: 30000, runWriteScope: createCharacterWriteScope({ storage, vault: idleVault(), key: KEY, coordination: realCoordination(storage, backend) }) }) }; };
  const a = mk(), b = mk();
  const pa = (await a.store.prepare({ text: bundleText })).preparation;
  a.storage.lostReplyNext = true;                      // the write lands, its read-back throws: the tab never acknowledges
  const outA = await a.store.commit(pa); assert.equal(outA.ok, false, 'the first tab could not confirm its save');
  assert.equal(JSON.parse(shared.map.get(KEY)).records.length, 1, 'but the record is stored');
  const pb = (await b.store.prepare({ text: bundleText })).preparation;
  const outB = await b.store.commit(pb);
  assert.equal(outB.ok, true, 'the next tab settles the open record and saves: ' + JSON.stringify(outB));
  assert.equal(JSON.parse(shared.map.get(KEY)).records.length, 2, 'both records are stored');
});

test('only the characters key is ever written by this scope: another key is refused for want of a record', async () => {
  const storage = tab(backing(), () => 0); const coord = realCoordination(storage, memoryBackend());
  const scope = createCharacterWriteScope({ storage, vault: idleVault(), key: KEY, coordination: coord });
  await assert.rejects(scope(async (mode) => mode.readDurable(['some.other.key'])), (e) => e.code === 'no-coordination');
  const r = await scope(async (mode) => mode.putKV('some.other.key', null, 'x', { operationId: 'o' }));
  assert.equal(r.status, 'not-written'); assert.equal(r.reason, 'no-coordination');
});

test('while the vault is on the freshness record is forgotten once (the vault moves the key in and out of the browser storage): the next plain hold starts from what it reads', async () => {
  const storage = tab(backing(), () => 0); let forgets = 0;
  const coordination = { ...lockOnly(), forget: async () => { forgets += 1; return true; } };
  const vault = { active: true, exclusive: true, readOnly: false, blocked: [], held: [] };
  const scope = createCharacterWriteScope({ storage, vault, withWriteMode: async (v, o, run) => run({}), key: KEY, coordination });
  await scope(async () => 1); await scope(async () => 2);
  assert.equal(forgets, 1, 'forgotten once while the vault stays on');
  vault.active = false; await scope(async () => 3); vault.active = true; await scope(async () => 4);
  assert.equal(forgets, 2, 'and once more after a plain hold in between');
});
// Adoption of a record that matches nothing, and the way out of an interrupted record with a foreign value, are tested in tests/character-write-scope-review.test.mjs (with the production setting).
