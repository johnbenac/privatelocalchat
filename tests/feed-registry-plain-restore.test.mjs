import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createFeedRegistryStore, createFeedRegistryCoordination, FEED_REGISTRY_KEY as key } from '../chat/encounters/feed-registry.mjs';
import { createRegisteredReportFeed } from '../chat/encounters/registered-report-feed.mjs';
import { createRegistry, apply } from '../vendor/connector-browser-esm/contracts/connections/0.1.0-draft.4/registry.mjs';
import { registeredHttpFeed } from '../vendor/connector-browser-esm/foundation/connectors/http-feed.mjs';
import { createMemoryStorage } from '../chat/characters/character-store.mjs';
import { createAppStorage, VAULT_MARKER } from '../chat/vault/vault-store.mjs';
import { createVaultControl } from '../chat/vault/vault-control.mjs';
import { createMemoryAdapter } from '../chat/vault/vault-db.mjs';
import { createVault } from '../chat/vault/vault.mjs';
import { createFakeIndexedDB } from './helpers/fake-indexeddb.mjs';
import { createLockTable } from './helpers/web-locks-fake.mjs';

const passphrase = 'synthetic local fixture';
const absentMarker = { ok: false, code: 'source_grant_required' };

async function setup(t) {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ type: 'snapshot', frontier: 'c1', head: 'c1', kinds: ['report'],
      records: [{ kind: 'report', id: 'beacon', revision: 1, data: { text: 'Fixture' } }] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const feed = id => ({
    id, label: 'Fixture feed', baseUrl: 'http://127.0.0.1:' + server.address().port + '/' + id + '/',
    secretRef: 'secret:report', approval: {
      sourceId: 'source:report', policyId: 'policy:report', policyRevision: 1, kind: 'report',
      sourceAudience: 'receiver', thread: 'thread-one', speaker: 'guest', audience: ['reader'],
    },
  });
  const idb = createFakeIndexedDB();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: idb });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'indexedDB', previous);
    else delete globalThis.indexedDB;
  });
  const realLocal = createMemoryStorage(), realSession = createMemoryStorage();
  const adapter = createMemoryAdapter(), table = createLockTable(), locks = table.page('owner');
  const app = createAppStorage({ realLocal, realSession });
  const control = createVaultControl({ app, adapter, realLocal, realSession, locks,
    feedIndexedDB: idb, iterations: 1000, reload: () => {}, docs: { all: async () => [], put: async () => {} } });
  const registry = (owner = app, page = locks) => createFeedRegistryStore({
    storage: owner.local, vault: owner, vaultAdapter: adapter, locks: page, waitMs: 20,
    coordination: createFeedRegistryCoordination(owner.local, idb),
  });
  const old = feed('fixture-one'), other = feed('fixture-two');
  const first = await registry().approve(old);
  const second = await registry().approve(other);
  assert.equal(first.revision, 1);
  assert.equal(second.revision, 2);
  await control.enable(passphrase);
  await control.removePlaintext();
  assert.equal(realLocal.getItem(key), null);

  let secretReads = 0;
  function transport(store, selected, revision) {
    return createRegisteredReportFeed({ registry: store, createRegistry, apply, registeredHttpFeed,
      resolveSecret(ref) { assert.equal(ref, 'secret:report'); secretReads++; return 'synthetic-only'; },
    })({ feed: selected, revision });
  }
  function cold() {
    const viewer = createAppStorage({ realLocal, realSession: createMemoryStorage() });
    return registry(viewer, table.page('cold'));
  }
  return { app, control, adapter, realLocal, idb, old, other, registry, cold, transport, requests,
    previousRevision: second.revision, secretReads: () => secretReads };
}

test('ordinary cryptographic erasure keeps vault-off available, and fresh approval restores only the selected scope', async t => {
  const r = await setup(t);
  const session = r.app.vaultSession;
  await session.putThread('erased-fixture', { id: 'erased-fixture', messages: [] });
  await session.delThread('erased-fixture');
  await session.compact();
  assert.equal((await r.registry().approve(r.old)).code, 'vault-protected');
  assert.equal((await r.registry().reapprove(r.old)).code, 'vault-protected');
  await r.control.disable(passphrase);
  assert.equal(await r.adapter.readHeader(), null);
  const cold = r.cold();
  assert.equal((await cold.read()).ok, false);
  const retained = await cold.readRetired();
  assert.equal(retained.authorizing, false);
  assert.deepEqual(retained.feeds.map(feed => feed.id), [r.old.id, r.other.id]);
  assert.ok(retained.feeds.every(feed => !Object.hasOwn(feed, 'secretRef')));
  const before = r.transport(cold, r.old, r.previousRevision);
  const denied = await before.poll();
  assert.equal(denied.code, absentMarker.code);
  assert.equal(r.secretReads(), 0);
  assert.deepEqual(r.requests, []);
  assert.equal((await cold.approve(r.old)).ok, false, 'ordinary approve cannot revive a retired list');

  const fresh = await cold.reapprove(r.old);
  assert.equal(fresh.ok, true);
  assert.ok(fresh.revision > r.previousRevision);
  assert.deepEqual((await cold.read()).feeds.map(feed => feed.id), [r.old.id]);
  assert.equal((await before.poll()).code, absentMarker.code, 'the old transport is never revived');
  assert.equal((await r.transport(cold, r.other, fresh.revision).poll()).code, absentMarker.code);
  assert.equal((await r.transport(cold, r.old, fresh.revision).poll()).ok, true);
  assert.equal(r.secretReads(), 1);
  assert.deepEqual(r.requests, ['/fixture-one/snapshot?kind=report&field=%5B%22report%22%2C%22text%22%5D']);
});

test('an unreadable omitted feed stays unauthorized across reload without probing feed IndexedDB during vault-off', async t => {
  const r = await setup(t);
  const prior = r.app.vaultSession;
  await prior.append({ scope: 'd:fixture-owner', event: { t: 'kv.set', k: 'l/' + key,
    v: JSON.stringify({ format: 1, revision: r.previousRevision, feeds: [r.old] }) } });
  await r.adapter.replaceLog({
    add: (await r.adapter.readLog()).filter(row => row.keyId === 'd:fixture-owner'),
    removeUpTo: Number.MAX_SAFE_INTEGER,
  });
  const lease = r.app.lease;
  prior.lock();
  r.app.detach();
  const reopened = await createVault({ adapter: r.adapter }).unlock(passphrase);
  assert.equal(reopened.state.kv.has('l/' + key), false);
  assert.equal(reopened.damaged.length, 0);
  assert.ok(reopened.destroyedRecords > 0);
  r.app.attach(reopened, { writer: true, lease, adapter: r.adapter });

  const opens = r.idb.log.length;
  await r.control.disable(passphrase);
  assert.equal(r.idb.log.length, opens, 'vault-off with no visible feed skips the separate database');
  assert.equal(await r.adapter.readHeader(), null);
  assert.equal(r.realLocal.getItem(VAULT_MARKER), null);
  assert.equal(r.realLocal.getItem(key), null);
  const cold = r.cold();
  assert.equal((await cold.read()).ok, false);
  assert.deepEqual((await cold.readRetired()).feeds, []);
  assert.equal((await cold.approve(r.old)).ok, false, 'absence after an unreadable copy requires explicit fresh approval');
  assert.equal((await r.transport(cold, r.old, r.previousRevision).poll()).code, absentMarker.code);
  assert.equal(r.secretReads(), 0);
  assert.deepEqual(r.requests, []);
});
