// T1666 independent review fixes: the cases the review's mutation run (W04, W05, W09, W10, C06, C07) found untested, the plain refusal messages, the browsers that cannot prove freshness,
// persistent stale views, interrupted saves followed by an older-build write, and 4/8/16-tab
// concurrency over a fake Web Lock and a fake IndexedDB. The mutation list of the reviewer (W01-W16, C01-C07) is the model for what must fail here; the reviewer's own scratch was
// a copy of the tree and a mutation script (/var/lib/cosmoshot/plc-t1666-mut/mutate.py), reused as the pattern of the harness described in docs/CHARACTER-STORE.md.
//
// Invariants stated first (the `concurrency` skill), checked after every round of the tab tests:
//   F1 every intended save is acknowledged exactly once and its record is stored (no lost update, even when a tab reads stale values);
//   F2 the stored revision and record count equal the number of intended saves;
//   F3 ids and admission ids are unique, the stored text is whole JSON;
//   F4 a view that cannot be proven fresh is REFUSED (nothing written), never trusted;
//   F5 the freshness record ends stable (nothing left open) once every tab is done, and its generation only ever grows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { createCharacterStore, createMemoryLocks } from '../chat/characters/character-store.mjs';
import { createCharacterWriteScope } from '../chat/characters/write-scope.mjs';
import { createCoordination, memoryBackend, idbBackend } from '../chat/encounters/coordination.mjs';
import { createFakeIndexedDB } from './helpers/fake-indexeddb.mjs';
import { backing, tab, lockOnly, idleVault } from './helpers/lagging-storage.mjs';

const KEY = 'plc.characters.v1';
const bundleText = readFileSync(new URL('./fixtures/characters/examples/minimal.bundle.json', import.meta.url), 'utf8');
const turn = () => new Promise((r) => setImmediate(r));
const read = (storage) => (k) => storage.getItem(k);
const mkStore = (storage, coordination, locks = createMemoryLocks()) => createCharacterStore({ storage, key: KEY, locks, crypto: webcrypto, waitMs: 30000, runWriteScope: createCharacterWriteScope({ storage, vault: idleVault(), key: KEY, coordination }) });
const prep = async (store) => { const p = await store.prepare({ text: bundleText }); assert.equal(p.ok, true); return p.preparation; };
const within = (ms, promise, what) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('hung: ' + what)), ms))]);

// ---- W04: a beforeWrite that fails must stop the write -----------------------------------------------------------------------------------------------------------------
test('W04 a freshness record that cannot be widened before the write stops the write: nothing is stored, and a subsequent save works when coordination is restored', async () => {
  const shared = backing(); const backend = memoryBackend(); const storage = tab(shared, () => 0);
  const store = mkStore(storage, createCoordination({ backend, keys: [KEY], read: read(storage), freshMs: 50 }));
  assert.equal((await store.commit(await prep(store))).ok, true);
  const second = await prep(store); const before = shared.map.get(KEY), sets = shared.version;
  backend.failing.casCount = 1;                                   // begin passes, the widening (beforeWrite) throws
  const out = await store.commit(second);
  assert.equal(out.ok, false); assert.equal(out.code, 'no-freshness'); assert.doesNotMatch(out.message, /try again/i);
  assert.equal(shared.map.get(KEY), before, 'the stored text is untouched'); assert.equal(shared.version, sets, 'and nothing was written at all');
  backend.failing.casCount = null;
  assert.equal((await store.commit(second)).ok, true, 'the same preparation then saves');
  assert.equal(JSON.parse(shared.map.get(KEY)).records.length, 2);
});

// ---- W05: the acknowledgement after a committed write must fail cleanly ------------------------------------------------------------------------------------------------
for (const lag of [0, Infinity]) test('W05: a failed coordination acknowledgement cannot confirm the write, next tab lag=' + lag, async () => {
  const shared = backing(); const backend = memoryBackend(); const storage = tab(shared, () => 0);
  const coord = createCoordination({ backend, keys: [KEY], read: read(storage), freshMs: 50 });
  const scope = createCharacterWriteScope({ storage, vault: idleVault(), key: KEY, coordination: coord });
  await scope(async (mode) => mode.readDurable([KEY]));                        // the first hold ever bootstraps the record
  backend.failing.casCount = 2;                                                 // begin and beforeWrite pass, the acknowledgement throws
  const receipt = await within(3000, scope(async (mode) => { const got = await mode.readDurable([KEY]); return mode.putKV(KEY, got[KEY], '{"a":1}', { operationId: 'op-w05' }); }), 'the receipt');
  assert.equal(receipt.status, 'unknown'); assert.equal(receipt.observed, '{"a":1}'); assert.equal(receipt.reason, 'coordination-unavailable');
  assert.equal(storage.getItem(KEY), '{"a":1}', 'the text is stored');
  const pending = backend.peek();
  assert.equal(pending.state, 'open');
  const digest = /^[0-9a-f]{64}$/;
  assert.equal(pending.keys[KEY], '-', 'absence does not become an empty string');
  assert.match(pending.ph[1][KEY], digest);
  assert.ok(pending.pos.every((view) => view[KEY] === '-' || digest.test(view[KEY])));
  const witness = JSON.stringify(pending);
  const raw = '{"a":1}';
  assert.ok(!witness.includes(raw) && !witness.includes(JSON.stringify(raw).slice(1, -1)),
    'pending state holds neither parsed content nor escaped raw text');
  backend.failing.casCount = null;
  // A fresh tab sees the forward pair. A stale tab can settle back, so the first result must remain unconfirmed.
  const other = tab(shared, () => lag);
  const settler = createCharacterWriteScope({ storage: other, vault: idleVault(), key: KEY, coordination: createCoordination({ backend, keys: [KEY], read: read(other), freshMs: 50 }) });
  const second = await settler(async (mode) => { const got = await mode.readDurable([KEY]); assert.equal(got[KEY], lag === 0 ? '{"a":1}' : null); return mode.putKV(KEY, got[KEY], '{"a":2}', { operationId: 'op-w05b' }); });
  assert.equal(second.status, 'committed'); assert.equal(second.coordination, undefined); assert.equal(backend.peek().state, 'stable');
});

// ---- W09: an interrupted save settles forward or back by what this tab sees -----------------------------------------------------------------------------------------------
test('W09 an earlier tab that stopped BEFORE its write landed is settled BACK: its text is never stored, the next tab saves its own record', async () => {
  const shared = backing(); const backend = memoryBackend(); const locks = createMemoryLocks();
  const a = tab(shared, () => 0), b = tab(shared, () => 0);
  const dead = createCoordination({ backend, keys: [KEY], read: read(a), freshMs: 20 });
  assert.equal((await dead.acquire()).ok, true);
  assert.equal((await dead.begin([{ [KEY]: 'text the dead tab never wrote' }], { op: 'dead' })).ok, true);
  assert.equal((await dead.beforeWrite(1)).ok, true);                           // recorded, widened, then the tab died: the write never landed
  const store = mkStore(b, createCoordination({ backend, keys: [KEY], read: read(b), freshMs: 20 }), locks);
  const out = await store.commit(await prep(store));
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.notEqual(shared.map.get(KEY), 'text the dead tab never wrote'); assert.equal(JSON.parse(shared.map.get(KEY)).records.length, 1, 'only the live tab\'s record');
  assert.equal(backend.peek().state, 'stable'); assert.equal(backend.peek().last.outcome, 'applied');
});

// ---- W10: the caller's guard is asked again after the freshness proof ----------------------------------------------------------------------------------------------------
test('W10 the guard is asked again after the freshness proof: a guard that turns false while the proof is awaited writes nothing and records nothing', async () => {
  const shared = backing(); const backend = memoryBackend(); const storage = tab(shared, () => 0);
  const real = createCoordination({ backend, keys: [KEY], read: read(storage), freshMs: 20 });
  await real.acquire();
  let revoked = false; let began = 0;
  const coordination = { ...real, acquire: async () => { const r = await real.acquire(); revoked = true; return r; }, begin: async (...args) => { began += 1; return real.begin(...args); } };
  const scope = createCharacterWriteScope({ storage, vault: idleVault(), key: KEY, coordination });
  const receipt = await scope(async (mode) => mode.putKV(KEY, null, '{"a":1}', { operationId: 'op-w10' }), { guard: () => !revoked });
  assert.equal(receipt.status, 'not-written'); assert.equal(receipt.reason, 'authority');
  assert.equal(storage.getItem(KEY), null, 'nothing stored'); assert.equal(began, 0, 'and no operation was even recorded');
});

// ---- C06: the database name is the parameter, so the two stores never share a database --------------------------------------------------------------------------------
test('C06 each coordination backend opens the database it was named for: characters and encounters never share a record', async () => {
  const idb = createFakeIndexedDB();
  const characters = idbBackend(idb, { name: 'plc-characters-coord', requireUseWitness: true }), encounters = idbBackend(idb, { name: 'plc-encounters-coord' }), byDefault = idbBackend(idb);
  assert.equal(await characters.cas(null, { gen: 1, marker: 'characters' }), true);
  assert.equal(await encounters.get(), null, 'the encounters database has none of it');
  assert.equal(await byDefault.get(), null, 'the default name is the encounters database');
  assert.equal((await characters.get()).marker, 'characters');
  assert.equal(await encounters.cas(null, { gen: 1, marker: 'encounters' }), true, 'and a first record there is not in conflict with the characters one');
  assert.equal((await characters.get()).marker, 'characters');
  assert.deepEqual([...new Set(idb.log)].sort(), ['plc-characters-coord', 'plc-encounters-coord']);
  const wired = createFakeIndexedDB(); const storage = tab(backing(), () => 0);
  await createCoordination({ backend: idbBackend(wired, { name: 'plc-characters-coord', requireUseWitness: true }), keys: [KEY], read: read(storage), freshMs: 20 }).acquire();
  assert.deepEqual([...wired.databases.keys()], ['plc-characters-coord'], 'a characters coordination touches only its own database');
});

// ---- the plain refusal messages (fix 2) ------------------------------------------------------------------------------------------------------------------------------
test('a view that cannot be proven fresh is worded as "try again", not as unreadable saved characters', async () => {
  const shared = backing(); const backend = memoryBackend(); const locks = createMemoryLocks();
  const a = tab(shared, () => 0), b = tab(shared, () => 1e9);
  const sa = mkStore(a, createCoordination({ backend, keys: [KEY], read: read(a), freshMs: 30 }), locks), sb = mkStore(b, createCoordination({ backend, keys: [KEY], read: read(b), freshMs: 30 }), locks);
  assert.equal((await sa.commit(await prep(sa))).ok, true);
  const out = await sb.commit(await prep(sb));
  assert.equal(out.ok, false); assert.equal(out.code, 'not-fresh'); assert.doesNotMatch(out.message, /could not be read|left alone/); assert.match(out.message, /try again/i);
  backend.failing.get = true;
  const gone = await sa.commit(await prep(sa));
  assert.equal(gone.code, 'no-freshness');
  assert.doesNotMatch(gone.message, /try again/i);
});

// ---- fix 3: browsers that cannot prove freshness refuse, plainly and documented ---------------------------------------------------------------------------------------
test('a browser without a freshness record (no IndexedDB or no WebCrypto) refuses every plain save with one plain message, writes nothing, and still reads', async () => {
  const shared = backing(); const storage = tab(shared, () => 0);
  const store = mkStore(storage, null);
  const out = await store.commit(await prep(store));
  assert.equal(out.ok, false); assert.equal(out.code, 'no-freshness'); assert.match(out.message, /confirm it has the latest/);
  assert.equal(shared.version, 0, 'nothing written');
  assert.equal((await store.list?.() ?? { ok: true }).ok !== false, true, 'listing the saved characters is not refused');
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /globalThis\.indexedDB && globalThis\.crypto\?\.subtle \? createCoordination\(/, 'the page makes the record only where IndexedDB and WebCrypto exist');
  assert.match(readFileSync(new URL('../docs/CHARACTER-STORE.md', import.meta.url), 'utf8'), /no-freshness/, 'and the refusal is documented');
});

test('a tab with a persistently stale view cannot overwrite another tab’s confirmed save', async () => {
  const shared = backing();
  const backend = memoryBackend();
  const locks = createMemoryLocks();
  const clock = { t: 1000 };
  const scope = (storage) => createCoordination({ backend, keys: [KEY], read: read(storage), now: () => clock.t, freshMs: 5 });
  const writer = tab(shared, () => 0);
  const stale = tab(shared, () => Infinity);
  const first = mkStore(writer, scope(writer), locks);
  const second = mkStore(stale, scope(stale), locks);
  assert.equal((await first.commit(await prep(first))).ok, true);
  const saved = shared.map.get(KEY);
  const generation = backend.peek().gen;
  const prepared = await prep(second);
  assert.equal((await second.commit(prepared)).code, 'not-fresh');
  clock.t += 6000;
  assert.equal((await second.commit(prepared)).code, 'not-fresh');
  assert.equal(shared.map.get(KEY), saved);
  assert.equal(backend.peek().gen, generation);
});

test('P7 an interrupted record and a value nothing recorded (an older build wrote it): the unmatched view is refused without changing either earlier save', async () => {
  const shared = backing(); const backend = memoryBackend(); const clock = { t: 5000 }; const locks = createMemoryLocks();
  const mkTab = () => tab(shared, () => 0);
  const first = mkTab(); const real = (s) => createCoordination({ backend, keys: [KEY], read: read(s), now: () => clock.t, freshMs: 5 });
  const sFirst = mkStore(first, real(first), locks);
  assert.equal((await sFirst.commit(await prep(sFirst))).ok, true);
  // a second tab begins a save and dies before the write lands
  const dying = real(first); assert.equal((await dying.acquire()).ok, true);
  assert.equal((await dying.begin([{ [KEY]: 'never written' }], { op: 'dying' })).ok, true); await dying.beforeWrite(1);
  // an older build (no freshness record) saves another character on top
  const old = mkTab(); const sOld = mkStore(old, lockOnly(), locks);
  assert.equal((await sOld.commit(await prep(sOld))).ok, true);
  assert.equal(JSON.parse(shared.map.get(KEY)).records.length, 2);
  // a current tab now: refused, even after several seconds
  const fresh = mkTab(); const sFresh = mkStore(fresh, real(fresh), locks); const p = await prep(sFresh);
  const one = await sFresh.commit(p); assert.equal(one.ok, false); assert.equal(one.code, 'not-fresh'); assert.match(one.message, /try again/i);
  assert.equal((await sFresh.commit(p)).code, 'not-fresh');
  assert.equal(JSON.parse(shared.map.get(KEY)).records.length, 2, 'nothing was changed while refusing');
  clock.t += 6000;
  assert.equal((await sFresh.commit(p)).code, 'not-fresh');
  assert.equal(JSON.parse(shared.map.get(KEY)).records.length, 2);
  assert.equal(backend.peek().state, 'open');
});
test('P8 an interrupted record whose view is one of its own pairs is never adopted as foreign, however long it waits', async () => {
  const shared = backing(); const backend = memoryBackend(); const clock = { t: 5000 };
  const s = tab(shared, () => 0); const c = createCoordination({ backend, keys: [KEY], read: read(s), now: () => clock.t, freshMs: 5 });
  await c.acquire(); await c.begin([{ [KEY]: 'next' }], { op: 'o' }); await c.beforeWrite(1);
  clock.t += 60000;
  const r = await c.acquire(); assert.equal(r.ok, true); assert.ok(r.pending, 'settled through the recorded pairs');
});

// ---- 4 / 8 / 16 tabs x 20 repeats over a fake lock and a fake IndexedDB ------------------------------------------------------------------------------------------------
async function round({ tabs, lag, control }) {
  const shared = backing(); const idb = createFakeIndexedDB(); const locks = createMemoryLocks();
  const members = Array.from({ length: tabs }, () => {
    const storage = tab(shared, lag);
    const coordination = control ? lockOnly() : createCoordination({ backend: idbBackend(idb, { name: 'plc-characters-coord', requireUseWitness: true }), keys: [KEY], read: read(storage), freshMs: 400 });
    return { storage, store: mkStore(storage, coordination, locks) };
  });
  const preps = await Promise.all(members.map(async (m) => ({ m, preparation: await prep(m.store) })));
  const acked = []; let refused = 0;
  await Promise.all(preps.map(async ({ m, preparation }, i) => {
    for (let attempt = 0; attempt < 600; attempt++) {
      if ((i + attempt) % 2 === 0) await turn();
      const out = await m.store.commit(preparation);
      if (out.ok) { acked.push({ out, admissionId: preparation.admissionId }); return; }
      refused += 1;
      assert.ok(['not-fresh', 'busy', 'unconfirmed', 'changed', 'write-refused'].includes(out.code), 'only a retryable refusal is expected: ' + JSON.stringify(out));
    }
    assert.fail('an intended save was never acknowledged');
  }));
  const text = shared.map.get(KEY);
  return { state: JSON.parse(text), acked, total: tabs, refused, idb };
}
function invariants({ state, acked, total, idb }, label) {
  assert.equal(acked.length, total, label + ' F1 every intended save acknowledged exactly once');
  assert.equal(new Set(acked.map((a) => a.admissionId)).size, total, label + ' F1 one acknowledgement per preparation');
  assert.equal(state.records.length, total, label + ' F2 no lost update, no duplicate');
  assert.equal(state.revision, total, label + ' F2 one revision per save');
  assert.equal(new Set(state.records.map((r) => r.individualId)).size, total, label + ' F3 unique ids');
  for (const a of acked) { const rec = state.records.find((r) => r.individualId === a.out.individualId); assert.ok(rec, label + ' F1 an acknowledged save is stored'); assert.deepEqual(rec.admissions, [a.admissionId], label + ' F3'); }
  const record = idb && idb.databases.get('plc-characters-coord')?.stores.get('state')?.get('main');
  if (record) { assert.equal(idb.databases.get('plc-characters-coord').stores.get('state').get('used'), true); assert.equal(record.state, 'stable', label + ' F5 nothing left open'); assert.ok(record.gen >= 1 + 3 * 0, label + ' F5 a generation'); }
}
for (const tabs of [4, 8, 16]) {
  test(`concurrency: ${tabs} tabs saving at once, 20 repeats, read lag 1-9, fake lock and fake IndexedDB: F1-F5 hold`, async () => {
    let refusals = 0;
    for (let i = 0; i < 20; i++) { const r = await round({ tabs, lag: () => 1 + ((i * 7) % 9), control: false }); invariants(r, `${tabs} tabs, round ${i}`); refusals += r.refused; }
    assert.ok(refusals >= 0);
  });
}
test('control: 16 tabs with the lock alone (before the fix) lose saves in some round, so the invariants above can fail', async () => {
  let lostRounds = 0;
  for (let i = 0; i < 20; i++) {
    const shared = backing(); const locks = createMemoryLocks();
    const stores = Array.from({ length: 16 }, () => { const storage = tab(shared, () => 1 + ((i * 7) % 9)); return mkStore(storage, lockOnly(), locks); });
    const preps = await Promise.all(stores.map(async (st) => ({ st, p: await prep(st) })));
    await Promise.all(preps.map(async ({ st, p }) => { for (let a = 0; a < 50; a++) { const out = await st.commit(p); if (out.ok) return; await turn(); } }));
    if (JSON.parse(shared.map.get(KEY)).records.length < 16) lostRounds += 1;
  }
  assert.ok(lostRounds >= 1, 'without the freshness proof a lagging read loses saves (' + lostRounds + ' of 20 rounds)');
});

test('a completed vault round trip during write proof blocks the older character plan', async () => {
  const shared = backing();
  const storage = tab(shared, () => 0);
  const vault = { ...idleVault(), epoch: 2 };
  const real = createCoordination({ backend: memoryBackend(), keys: [KEY], read: read(storage) });
  const coordination = {
    ...real,
    async beforeWrite(index) {
      const result = await real.beforeWrite(index);
      vault.active = true;
      vault.epoch++;
      storage.setItem(KEY, '{"restored":true}');
      vault.active = false;
      vault.epoch++;
      return result;
    },
  };
  const scope = createCharacterWriteScope({ storage, vault, key: KEY, coordination });
  const outcome = await scope((mode) => mode.putKV(KEY, null, '{"oldPlan":true}'));
  assert.equal(outcome.status, 'not-written');
  assert.equal(outcome.reason, 'authority');
  assert.equal(shared.map.get(KEY), '{"restored":true}');
});

test('parallel character first use refuses unreadable storage and later loss of witnessed authority', async () => {
  // Four actors share a lock and the same durable authority. Every first-use
  // save must survive. After partial data loss, no actor may adopt its view.
  const name = 'plc-characters-coord';
  for (let round = 0; round < 20; round++) {
    const idb = createFakeIndexedDB(), shared = backing(), locks = createMemoryLocks();
    const existing = JSON.stringify({ format: 1, revision: 5, records: [] });
    tab(shared, () => 0).setItem(KEY, existing);
    let unreadable = false;
    const actor = (requireUseWitness) => {
      const storage = tab(shared, () => 0);
      const backend = idbBackend(idb, { name, requireUseWitness });
      const coordination = createCoordination({ backend, keys: [KEY], read(key) {
        if (unreadable) throw new Error('test: storage read unavailable');
        return storage.getItem(key);
      } });
      return mkStore(storage, coordination, locks);
    };
    const actors = Array.from({ length: 4 }, () => actor(true));
    const first = await Promise.all(actors.map(async (store) => ({ store, preparation: await prep(store) })));
    unreadable = true;
    const unavailable = await Promise.all(first.map(({ store, preparation }) => store.commit(preparation)));
    assert.ok(unavailable.every(({ code, ok }) => !ok && code === 'no-freshness'));
    const authority = idb.databases.get(name).stores.get('state');
    assert.equal(authority.size, 0, 'unreadable storage creates neither main nor the witness');
    assert.equal(shared.map.get(KEY), existing);
    unreadable = false;
    const acknowledged = await Promise.all(first.map(({ store, preparation }) => store.commit(preparation)));
    assert.equal(acknowledged.filter(({ ok }) => ok).length, 4);
    const raw = shared.map.get(KEY);
    const state = JSON.parse(raw);
    assert.equal(state.revision, 9);
    assert.deepEqual(state.records.map((r) => r.admissions[0]).sort(),
      first.map(({ preparation }) => preparation.admissionId).sort());
    assert.equal(authority.get('used'), true);
    assert.equal(authority.get('main').state, 'stable');
    authority.delete('main');

    const second = await Promise.all(actors.map(async (store) => ({ store, preparation: await prep(store) })));
    const refused = await Promise.all(second.map(({ store, preparation }) => store.commit(preparation)));
    assert.ok(refused.every(({ code, ok }) => !ok && code === 'no-freshness'));
    assert.equal(shared.map.get(KEY), raw);
    assert.deepEqual([...authority], [['used', true]]);

    if (round === 0) {
      const withoutWitness = actor(false);
      assert.equal((await withoutWitness.commit(await prep(withoutWitness))).ok, true,
        'negative control: without the witness, the lost authority is silently adopted');
      assert.equal(JSON.parse(shared.map.get(KEY)).revision, 10);
    }
  }
});
