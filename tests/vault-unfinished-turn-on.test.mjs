// T1075: a turn-on that was cut off (a real kill) can lose its local-storage records (setup note, marker) while the vault's IndexedDB header and records survive.
// Whatever local storage kept, the stored header says "a vault was started": the same passphrase finishes it, another one changes nothing, the unencrypted copy stays.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createVault } from '../chat/vault/vault.mjs';
import { createMemoryAdapter } from '../chat/vault/vault-db.mjs';
import { createAppStorage, memoryStorage, VAULT_MARKER, unfinishedTurnOn, bootVault, resetBootForTests } from '../chat/vault/vault-store.mjs';
import { createVaultControl } from '../chat/vault/vault-control.mjs';
import { readOffer } from '../chat/vault/first-run-offer.mjs';
import { createFakeIndexedDB } from './helpers/fake-indexeddb.mjs';
import { createLockTable } from './helpers/web-locks-fake.mjs';

globalThis.indexedDB ||= {}; // the vault control asks only whether the browser has one; every test passes its own memory adapter
const FAST = 1000;
const THREADS = JSON.stringify([{ id: 'a', title: 'one', messages: [{ role: 'user', content: 'hi' }] }]);
/** The page goes away: the session is forgotten and its writer lock is let go. */
const closeTab = async (r) => { const lease = r.app.lease; r.app.vaultSession.lock(); r.app.detach(); await lease?.release(); };
const rig = (local = {}) => {
  const realLocal = memoryStorage({ chatThreads: THREADS, ...local }), realSession = memoryStorage(), adapter = createMemoryAdapter();
  const app = createAppStorage({ realLocal, realSession });
  const control = createVaultControl({ app, adapter, feedIndexedDB: createFakeIndexedDB(), realLocal, realSession, docs: { all: async () => [], put: async () => {} }, dropDocsDb: async () => {}, iterations: FAST, reload: () => {}, locks: createLockTable().page('control') });
  return { app, realLocal, realSession, adapter, control };
};

test('the derivation: a stored header without a marker that says it was made is an unfinished turn-on', () => {
  assert.equal(unfinishedTurnOn({ header: { format: 'plc-vault/2' }, markerText: null }), true);
  assert.equal(unfinishedTurnOn({ header: { format: 'plc-vault/2' }, markerText: '' }), true);
  assert.equal(unfinishedTurnOn({ header: { format: 'plc-vault/2' }, markerText: 'not json' }), true);
  assert.equal(unfinishedTurnOn({ header: { format: 'plc-vault/2' }, markerText: JSON.stringify({ autoMinutes: 5 }) }), true, 'a marker without createdAt is not proof of a finished vault');
  assert.equal(unfinishedTurnOn({ header: { format: 'plc-vault/2' }, markerText: JSON.stringify({ autoMinutes: 0, createdAt: 1 }) }), false);
  assert.equal(unfinishedTurnOn({ header: null, markerText: null }), false);
});

test('header stored, setup note and marker lost: another passphrase is refused and changes nothing, the same one finishes it', async () => {
  const r = rig();
  await createVault({ adapter: r.adapter }).create('pw', { iterations: FAST }).then((s) => s.lock()); // the durable part of a cut-off turn-on
  assert.equal(readOffer(r.realLocal), null);
  assert.equal(r.realLocal.getItem(VAULT_MARKER), null);
  const before = r.realLocal.getItem('chatThreads');
  await assert.rejects(r.control.enable('other pass'), (e) => e.code === 'interrupted' && /same passphrase/.test(e.message));
  assert.equal(r.realLocal.getItem('chatThreads'), before);
  assert.equal(r.realLocal.getItem(VAULT_MARKER), null);
  assert.ok(await r.adapter.readHeader(), 'the stored vault is still there');
  const done = await r.control.enable('pw');
  assert.ok(done.remaining.includes('chatThreads'), 'the unencrypted copy is still there until the person agrees to remove it');
  assert.equal(r.realLocal.getItem('chatThreads'), before);
  assert.ok(JSON.parse(r.realLocal.getItem(VAULT_MARKER)).createdAt, 'the marker is written last');
  await closeTab(r);
  const s = await createVault({ adapter: r.adapter }).unlock('pw');
  assert.equal(s.state.threads.get('a').title, 'one');
  s.lock();
});

test('a complete vault whose marker was lost: the same passphrase verifies it again and ends in a normal vault', async () => {
  const r = rig();
  await r.control.enable('pw');
  await closeTab(r);
  r.realLocal.removeItem(VAULT_MARKER); // what the kill took away
  assert.equal(unfinishedTurnOn({ header: await r.adapter.readHeader(), markerText: r.realLocal.getItem(VAULT_MARKER) }), true);
  await assert.rejects(r.control.enable('wrong'), { code: 'interrupted' });
  await r.control.enable('pw');
  assert.ok(JSON.parse(r.realLocal.getItem(VAULT_MARKER)).createdAt);
  assert.equal(r.realLocal.getItem('chatThreads'), THREADS);
  await closeTab(r);
});

test('a vault with its marker is still "already on", never resumed', async () => {
  const r = rig();
  await r.control.enable('pw');
  await closeTab(r);
  await assert.rejects(r.control.enable('pw'), { code: 'exists' });
});

test('start-up with a stored header and no marker starts plain, says so, and changes nothing', async () => {
  resetBootForTests();
  const adapter = createMemoryAdapter(), realLocal = memoryStorage({ chatThreads: THREADS });
  await createVault({ adapter }).create('pw', { iterations: FAST }).then((s) => s.lock());
  const result = await bootVault({ adapter, realLocal });
  assert.equal(result.vault, false);
  assert.equal(result.unfinished, true);
  assert.equal(globalThis.__plcVaultUnfinished, true);
  assert.equal(realLocal.getItem('chatThreads'), THREADS);
  assert.equal(realLocal.getItem(VAULT_MARKER), null);
  assert.ok(await adapter.readHeader());
  resetBootForTests(); delete globalThis.__plcVaultUnfinished;
  const plain = await bootVault({ adapter: createMemoryAdapter(), realLocal: memoryStorage() });
  assert.deepEqual(plain, { vault: false });
});
