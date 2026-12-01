import test from 'node:test';
import assert from 'node:assert/strict';
import { createFeedRegistryStore, createFeedRegistryCoordination, FEED_REGISTRY_KEY as key } from '../chat/encounters/feed-registry.mjs';
import { createCoordination, memoryBackend } from '../chat/encounters/coordination.mjs';
import { createVault } from '../chat/vault/vault.mjs';
import { createAppStorage } from '../chat/vault/vault-store.mjs';
import { createMemoryAdapter } from '../chat/vault/vault-db.mjs';
import { createMemoryStorage } from '../chat/characters/character-store.mjs';
import { createFakeIndexedDB } from './helpers/fake-indexeddb.mjs';
import { createLockTable, providedLease } from './helpers/web-locks-fake.mjs';
import { backing, tab } from './helpers/lagging-storage.mjs';

const fixture = (id = 'feed-one') => ({
  id, label: 'Fixture report', baseUrl: 'http://127.0.0.1:8123/feed/', secretRef: 'secret:report',
  approval: {
    sourceId: 'source:report', policyId: 'policy:report', policyRevision: 1, kind: 'report',
    sourceAudience: 'receiver', thread: 'thread-one', speaker: 'guest', audience: ['reader'],
  },
});
const plain = () => ({ active: false, protected: false, epoch: 1 });
const noHeader = { readHeader: async () => null };
const deferred = () => Promise.withResolvers();
const locksFor = () => createLockTable().page('tab');
function make({ storage = createMemoryStorage(), vault = plain(), locks = locksFor(), backend = memoryBackend(), vaultAdapter = noHeader, waitMs } = {}) {
  return createFeedRegistryStore({
    storage, vault, locks, vaultAdapter, waitMs,
    coordination: createCoordination({ backend, keys: [key], read: name => storage.getItem(name), freshMs: 25 }),
  });
}

test('the store persists explicit report approval and only an opaque secret reference', async () => {
  const storage = createMemoryStorage(), registry = make({ storage });
  const feed = fixture();
  assert.equal(storage.getItem(key), null, 'opening the store writes no feed configuration');
  assert.deepEqual(await registry.read(), { ok: true, revision: 0, feeds: [] });
  assert.deepEqual(await registry.approve(feed), { ok: true, revision: 1 });
  assert.deepEqual(await registry.approve(feed), { ok: true, revision: 1 });
  assert.deepEqual(JSON.parse(storage.getItem(key)), { format: 1, revision: 1, feeds: [feed] });
  assert.deepEqual(await registry.read(), { ok: true, revision: 1, feeds: [feed] });
  assert.deepEqual(await registry.revoke(feed.id), { ok: true, revision: 2 });
  assert.deepEqual(await registry.read(), { ok: true, revision: 2, feeds: [] });
});

test('invalid endpoints, credentials and scopes are refused without writing', async () => {
  const storage = createMemoryStorage(), registry = make({ storage });
  for (const baseUrl of [
    'http://example.com/', 'https://user:pass@example.com/', 'https://example.com/?token=abc',
    'https://example.com/#fragment', 'https://example.com/?', 'https://example.com/#', 'https://example.com/path', 'https://EXAMPLE.com/',
    'http://127.1:8123/', 'https://example.com./', 'https://example.com/%2Ffeed/',
  ]) assert.deepEqual(await registry.approve({ ...fixture(), baseUrl }), { ok: false, code: 'invalid-feed' });
  for (const extra of [
    { bearer: 'fixture-secret' }, { password: 'fixture-secret' }, { secretRef: 'fixture-secret' },
    { approval: { ...fixture().approval, kind: 'image' } },
    { approval: { ...fixture().approval, audience: ['reader', 'reader'] } },
  ]) assert.deepEqual(await registry.approve({ ...fixture(), ...extra }), { ok: false, code: 'invalid-feed' });
  assert.equal(storage.getItem(key), null);
});

test('pending or stale authority does not admit a report after an uncertain or completed revoke', async () => {
  const shared = backing(), backend = memoryBackend(), table = createLockTable();
  const writer = make({ storage: tab(shared, () => 0), locks: table.page('writer'), backend });
  const staleStorage = tab(shared, () => 0);
  const stale = make({ storage: staleStorage, locks: table.page('stale'), backend });
  assert.equal((await writer.approve(fixture())).ok, true);
  const approved = shared.map.get(key);
  assert.equal(staleStorage.getItem(key), approved);
  const fixed = Object.create(staleStorage);
  fixed.getItem = name => name === key ? approved : staleStorage.getItem(name);
  const fixedTab = make({ storage: fixed, locks: table.page('fixed'), backend });
  backend.failing.casCount = 2;
  assert.equal((await writer.revoke('feed-one')).code, 'unconfirmed');
  assert.equal((await fixedTab.withFeed('feed-one', () => assert.fail('admission must not run'))).code, 'recovery-unproven');
  backend.failing.casCount = null;
  assert.equal((await writer.revoke('feed-one')).ok, true);
  assert.equal((await fixedTab.withFeed('feed-one', () => assert.fail('admission must not run'))).code, 'stale-view');
  assert.deepEqual(await stale.read(), { ok: true, revision: 2, feeds: [] });
});

test('local dispatch orders against revoke, and an escaped dispatch guard loses authority', async () => {
  const storage = createMemoryStorage(), backend = memoryBackend(), table = createLockTable();
  const admit = make({ storage, backend, locks: table.page('admit') });
  const revoke = make({ storage, backend, locks: table.page('revoke') });
  await admit.approve(fixture());
  const entered = deferred(), release = deferred();
  let escaped;
  const admission = admit.withFeed('feed-one', async (feed, { revision, guard }) => {
    assert.equal(revision, 1);
    assert.equal(feed.id, 'feed-one');
    assert.equal(guard(), true);
    escaped = guard;
    entered.resolve();
    await release.promise;
    return 'local receipt';
  }, { expectedRevision: 1 });
  await entered.promise;
  const revoking = revoke.revoke('feed-one');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(table.queued('plc-feed-registry'), 0, 'fake writer claim waits outside the feature lock');
  assert.equal(table.queued('plc-vault-writer'), 1);
  release.resolve();
  assert.deepEqual(await admission, { ok: true, value: 'local receipt' });
  assert.equal(escaped(), false);
  assert.deepEqual(await revoking, { ok: true, revision: 2 });
  assert.equal((await admit.withFeed('feed-one', () => assert.fail(), { expectedRevision: 1 })).code, 'feed-not-approved');
  assert.equal((await admit.approve(fixture())).revision, 3);
  assert.equal((await admit.withFeed('feed-one', () => assert.fail(), { expectedRevision: 1 })).code, 'feed-not-approved');
});

test('authority refuses protected, unknown or newer storage without overwriting bytes', async () => {
  const storage = createMemoryStorage();
  storage.setItem(key, '{"format":2,"revision":1,"feeds":[]}');
  const cases = [
    { vault: { ...plain(), protected: true }, expected: 'vault-protected' },
    { vaultAdapter: { readHeader: async () => ({ encrypted: true }) }, expected: 'vault-protected' },
    { vaultAdapter: { readHeader: async () => { throw Error('fixture'); } }, expected: 'vault-state-unconfirmed' },
    { expected: 'newer-format' },
  ];
  for (const { expected, ...config } of cases) {
    const registry = make({ storage, ...config });
    assert.equal((await registry.read()).code, expected);
    assert.equal((await registry.approve(fixture())).code, expected);
    assert.equal(storage.getItem(key), '{"format":2,"revision":1,"feeds":[]}');
  }
});

test('a restored nonempty registry cannot authorize or write while its coordination record is absent', async () => {
  const storage = createMemoryStorage(), locks = locksFor();
  const raw = JSON.stringify({ format: 1, revision: 2, feeds: [fixture()] });
  storage.setItem(key, raw);
  const registry = createFeedRegistryStore({
    storage, locks, vault: plain(), vaultAdapter: noHeader,
    coordination: createFeedRegistryCoordination(storage, createFakeIndexedDB()),
  });
  assert.equal((await registry.read()).code, 'coordination-absent-journal');
  assert.equal((await registry.withFeed('feed-one', () => assert.fail('admission must not run'))).code, 'coordination-absent-journal');
  assert.equal((await registry.approve(fixture('other'))).code, 'coordination-absent-journal');
  assert.equal(storage.getItem(key), raw);
});

test('interrupted reapproval leaves retained rows unauthorized and permits a new explicit attempt', async () => {
  const storage = createMemoryStorage(), backend = memoryBackend();
  const original = fixture('original'), selected = fixture('selected');
  const originalRaw = JSON.stringify({ format: 1, revision: 7, feeds: [original] });
  storage.setItem(key, originalRaw);
  const coordination = createCoordination({
    backend, keys: [key], read: name => storage.getItem(name), freshMs: 15,
    hasIntent: () => storage.getItem(key) !== null,
  });
  const realStage = coordination.stageRestore;
  let loseProof = true;
  coordination.stageRestore = (rows, guard) => loseProof && rows[key].startsWith('{')
    ? Promise.resolve({ ok: false, code: 'restore-unconfirmed' }) : realStage(rows, guard);
  const registry = createFeedRegistryStore({ storage, vault: plain(), locks: locksFor(), vaultAdapter: noHeader, coordination });

  const write = storage.setItem;
  storage.setItem = () => {}; // stop after retirement but before raw value actually changes
  assert.deepEqual(await registry.reapprove(selected), { ok: false, code: 'unconfirmed' });
  assert.equal(storage.getItem(key), originalRaw);
  storage.setItem = write;

  assert.deepEqual(await registry.reapprove(selected), { ok: false, code: 'unconfirmed' });
  assert.deepEqual((await registry.readRetired()).feeds.map(feed => feed.id), [selected.id]);
  assert.equal((await registry.withFeed(selected.id, () => assert.fail('no proof'))).ok, false);
  assert.equal((await registry.withFeed(original.id, () => assert.fail('no proof'))).ok, false);

  loseProof = false;
  assert.deepEqual(await registry.reapprove(selected), { ok: true, revision: 9 });
  assert.deepEqual((await registry.read()).feeds, [selected]);
});

test('the first-release registry cannot read or write inside an active or locked vault', async () => {
  const adapter = createMemoryAdapter();
  const engine = createVault({ adapter });
  const session = await engine.create('fixture-only', { iterations: 1000 });
  const realLocal = createMemoryStorage(), realSession = createMemoryStorage();
  const app = createAppStorage({ realLocal, realSession });
  app.attach(session, { writer: true, lease: providedLease(), adapter });
  const registry = make({ storage: app.local, vault: app, vaultAdapter: adapter });
  const protectedResult = { ok: false, code: 'vault-protected' };
  for (const result of await Promise.all([
    registry.approve(fixture()), registry.reapprove(fixture()), registry.revoke(fixture().id),
    registry.read(), registry.readRetired(), registry.withFeed(fixture().id, () => assert.fail('protected admission')),
  ])) assert.deepEqual(result, protectedResult);
  assert.equal(realLocal.getItem(key), null);
  const reloaded = await engine.unlock('fixture-only');
  assert.equal(reloaded.state.kv.has('l/' + key), false);
  reloaded.lock();
  session.lock();
  assert.deepEqual(await registry.read(), protectedResult);
});

test('four concurrent writers across 20 runs retain each approval and revoke in order', async () => {
  for (let round = 0; round < 20; round++) {
    const storage = createMemoryStorage(), backend = memoryBackend(), table = createLockTable();
    const tabs = Array.from({ length: 4 }, (_, index) => make({ storage, backend, locks: table.page(index) }));
    const ids = tabs.map((_, index) => 'feed-' + index);
    const writes = await Promise.all(tabs.map((store, index) => store.approve(fixture(ids[index]))));
    assert.deepEqual(writes.map(result => result.revision).sort(), [1, 2, 3, 4]);
    assert.deepEqual((await tabs[3].read()).feeds.map(feed => feed.id).sort(), ids);
    assert.ok((await Promise.all(tabs.map((store, index) => store.revoke(ids[index])))).every(result => result.ok));
    assert.deepEqual(await tabs[0].read(), { ok: true, revision: 8, feeds: [] });
    assert.deepEqual(table.heldNames(), []);
  }
});

test('saved approval drives a real read-only HTTP feed and revocation stops subsequent requests', async (t) => {
  const [{ createServer }, { once }, { createRegisteredReportFeed }, { createRegistry, apply }, { registeredHttpFeed }] =
    await Promise.all([
      import('node:http'), import('node:events'), import('../chat/encounters/registered-report-feed.mjs'),
      import('../vendor/connector-browser-esm/contracts/connections/0.1.0-draft.4/registry.mjs'),
      import('../vendor/connector-browser-esm/foundation/connectors/http-feed.mjs')
    ]);
  const requests = [];
  const server = createServer((request, response) => {
    requests.push({ method: request.method, url: request.url, authorized: request.headers.authorization === 'Bearer test-feed-token' });
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ type: 'snapshot', frontier: 'c1', head: 'c1', kinds: ['report'],
      records: [{ kind: 'report', id: 'beacon', revision: 1, data: { text: 'The beacon is violet.' } }] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const registry = make();
  const feed = { ...fixture(), baseUrl: 'http://127.0.0.1:' + server.address().port + '/feed/' };
  let secretReads = 0;
  const open = createRegisteredReportFeed({ registry, createRegistry, apply, registeredHttpFeed,
    resolveSecret(ref) {
      assert.equal(ref, feed.secretRef);
      secretReads += 1;
      return 'test-feed-token';
    } });
  assert.equal((await open({ feed, revision: 0 }).poll()).code, 'source_grant_required');
  assert.equal(secretReads, 0);
  assert.equal(requests.length, 0);

  const approved = await registry.approve(feed);
  assert.equal(approved.ok, true);
  const transport = open({ feed, revision: approved.revision });
  const selected = await transport.poll();
  assert.equal(selected.ok, true);
  assert.deepEqual(selected.observations.map(item => item.data), [{ text: 'The beacon is violet.' }]);
  assert.deepEqual(requests, [{ method: 'GET', url: '/feed/snapshot?kind=report&field=%5B%22report%22%2C%22text%22%5D', authorized: true }]);

  assert.equal((await registry.revoke(feed.id)).ok, true);
  assert.equal((await transport.poll()).code, 'source_grant_required');
  assert.equal(requests.length, 1);
  assert.equal(secretReads, 1);
});
