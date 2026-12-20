import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryLocks } from '../chat/characters/character-store.mjs';
import { createIdentityLinkCoordination, createIdentityLinkStore as createRealIdentityLinkStore, IDENTITY_LINKS_KEY as key } from '../chat/connections/link-store.mjs';
import { createMemoryAdapter } from '../chat/vault/vault-db.mjs';
import { createVault } from '../chat/vault/vault.mjs';
import { createAppStorage, memoryStorage, VAULT_MARKER, VAULT_WRITER_LOCK, withWriteMode } from '../chat/vault/vault-store.mjs';
import { createVaultControl } from '../chat/vault/vault-control.mjs';
import { createLockTable, providedLease } from './helpers/web-locks-fake.mjs';
import { createFakeIndexedDB } from './helpers/fake-indexeddb.mjs';
import { createFixtureIdentityLinkStore as createIdentityLinkStore, fixtureLinkProof, fixtureLinkTime } from './helpers/fixture-identity-links.mjs';

const passphrase = 'synthetic link storage test';
const unrelatedKey = 'plc.prefs.v1';
const candidate = subject => ({ issuer: 'fixture', subject, linkedAt: fixtureLinkTime, via: 'handoff' });
const record = subject => ({ id: 'link-' + subject, ...candidate(subject) });
const encode = links => JSON.stringify({ format: 1, links });
const unconfirmed = { ok: false, code: 'unconfirmed' };

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function rig() {
  const realLocal = memoryStorage({ [VAULT_MARKER]: '1', unrelated: 'raw value' });
  const realSession = memoryStorage();
  const adapter = createMemoryAdapter();
  const append = adapter.append.bind(adapter);
  const vault = createVault({ adapter });
  let session = await vault.create(passphrase, { iterations: 1000 });
  let lease = providedLease();
  const app = createAppStorage({ realLocal, realSession });
  app.attach(session, { writer: true, lease, adapter });
  const locks = createMemoryLocks();
  const identityIndexedDB = createFakeIndexedDB();
  const linked = (id = 'link-one') => createIdentityLinkStore({
    storage: app.local, vault: app, locks, vaultAdapter: adapter,
    coordination: createIdentityLinkCoordination(app.local, identityIndexedDB), newId: () => id
  });
  const docs = { all: async () => [], put: async () => {} };
  const control = createVaultControl({
    app, adapter, realLocal, realSession, docs,
    iterations: 1000, reload: () => {}, locks, identityIndexedDB
  });
  const persisted = async (name = key) => {
    const fresh = await vault.unlock(passphrase);
    try { return fresh.state.kv.get('l/' + name) ?? null; }
    finally { fresh.lock(); }
  };
  async function reopen() {
    session.lock();
    app.detach();
    lease = providedLease();
    session = await vault.unlock(passphrase);
    app.attach(session, { writer: true, lease, adapter });
  }
  return {
    app, adapter, append, realLocal, linked, control, persisted, reopen, identityIndexedDB, docs,
    get session() { return session; }, get lease() { return lease; }
  };
}

test('a committed link projects exactly into the visible mirror and survives reopen and disable', async () => {
  const r = await rig();
  const store = r.linked();
  assert.deepEqual(await store.add(candidate('one')), { ok: true, status: 'linked', link: record('one') });
  assert.equal(r.realLocal.getItem(key), null);
  const expected = encode([record('one')]);
  assert.equal(await r.persisted(), expected);
  assert.equal(r.app.local.getItem(key), expected);
  assert.equal(r.app.snapshot().local[key], expected);

  await r.reopen();
  assert.deepEqual(await store.read(), { ok: true, links: [record('one')] });
  await r.control.disable(passphrase);
  assert.equal(r.realLocal.getItem(key), expected);
  assert.equal(r.realLocal.getItem('unrelated'), 'raw value');
  assert.equal(r.realLocal.getItem(VAULT_MARKER), null);
  assert.equal(await r.adapter.readHeader(), null);
});

test('an attached read-only vault can read links until its session locks', async () => {
  const r = await rig();
  await r.linked().add(candidate('one'));
  const retained = encode([record('retained')]);
  r.realLocal.setItem(key, retained);
  r.app.attach(r.session, { writer: false, adapter: r.adapter });
  const reader = createIdentityLinkStore({
    storage: r.app.local, vault: r.app, locks: null, coordination: null,
    vaultAdapter: { async readHeader() { assert.fail('an unlocked read uses the attached session'); } }
  });
  assert.deepEqual(await reader.read(), { ok: true, links: [record('one')] });
  r.session.lock();
  assert.deepEqual(await reader.read(), { ok: false, code: 'vault-protected' });
  r.app.detach();
  assert.deepEqual(await reader.read(), { ok: false, code: 'vault-protected' });
  assert.equal(r.realLocal.getItem(key), retained);
});

test('a refused encrypted append preserves the exact prior value in the mirror and disable snapshot', async () => {
  const r = await rig();
  assert.equal((await r.linked().add(candidate('one'))).status, 'linked');
  const before = encode([record('one')]);
  const entries = await r.adapter.readLog();
  r.adapter.append = async () => { throw new Error('injected disk refusal'); };
  assert.deepEqual(await r.linked('link-two').add(candidate('two')), unconfirmed);
  assert.equal(await r.persisted(), before);
  assert.equal(r.app.local.getItem(key), before);
  assert.deepEqual(await r.adapter.readLog(), entries);
  assert.ok(r.realLocal.getItem(VAULT_MARKER));
  await r.control.disable(passphrase);
  assert.equal(r.realLocal.getItem(key), before);
});

test('a lost durable reply fences disable and retry until reopen, which restores exactly one link', async () => {
  const r = await rig();
  const store = r.linked();
  r.adapter.append = async (...args) => {
    await r.append(...args);
    throw new Error('injected reply loss after commit');
  };
  assert.deepEqual(await store.add(candidate('one')), unconfirmed);
  const exact = encode([record('one')]);
  assert.equal(await r.persisted(), exact);
  assert.equal(r.app.local.getItem(key), null);
  const before = await r.adapter.readLog();
  const header = await r.adapter.readHeader();
  assert.deepEqual(await store.add(candidate('one')), { ok: false, code: 'identity-link-unreconciled' });
  await assert.rejects(r.control.disable(passphrase), { code: 'identity-link-unreconciled' });
  assert.deepEqual(await r.adapter.readHeader(), header);
  assert.deepEqual(await r.adapter.readLog(), before);
  assert.equal(r.realLocal.getItem(VAULT_MARKER), '1');
  assert.equal(r.realLocal.getItem(key), null);
  assert.equal(r.app.active, true);

  await r.reopen();
  assert.equal(r.app.local.getItem(key), exact);
  assert.deepEqual(await store.add(candidate('one')), { ok: true, status: 'already-linked', link: record('one') });
  assert.deepEqual(await r.adapter.readLog(), before);
  r.adapter.append = r.append;
  assert.deepEqual(await store.remove('link-one'), { ok: true, status: 'removed' });
  await r.control.disable(passphrase);
  assert.equal(r.realLocal.getItem(key), encode([]));
});

test('the identity receipt excludes legacy and generic writes while unrelated queued writes still land', async () => {
  const r = await rig();
  const reached = deferred(), resume = deferred();
  let pauseOne = true;
  r.adapter.append = async (...args) => {
    if (pauseOne) {
      pauseOne = false;
      reached.resolve();
      await resume.promise;
    }
    await r.append(...args);
  };
  const pending = r.linked().add(candidate('one'));
  await reached.promise;
  try {
    r.app.local.setItem(key, encode([record('unexpected')]));
    r.app.local.removeItem(key);
    r.app.local.setItem(unrelatedKey, '{"unrelated":true}');
    assert.equal(r.app.local.getItem(key), null);
    assert.equal(r.app.local.getItem(unrelatedKey), '{"unrelated":true}');
    await assert.rejects(withWriteMode(r.app, { feature: 'other' }, mode =>
      mode.putKV(key, null, encode([record('unexpected')]))), { code: 'authority' });
    await assert.rejects(r.control.disable(passphrase), { code: 'busy' });
    assert.equal(r.realLocal.getItem(VAULT_MARKER), '1');
  } finally {
    resume.resolve();
  }
  assert.equal((await pending).status, 'linked');
  await r.app.flush();
  assert.equal(await r.persisted(), encode([record('one')]));
  assert.equal(await r.persisted(unrelatedKey), '{"unrelated":true}');
});

test('a disable in progress refuses new encrypted writes and preserves the protected vault on refusal', async () => {
  const r = await rig();
  await r.linked().add(candidate('one'));
  const header = await r.adapter.readHeader();
  const readHeader = r.adapter.readHeader.bind(r.adapter);
  const reached = deferred(), resume = deferred();
  let pauseOne = true;
  r.adapter.readHeader = async () => {
    if (pauseOne) {
      pauseOne = false;
      reached.resolve();
      await resume.promise;
    }
    return readHeader();
  };
  const pending = r.control.disable('wrong passphrase');
  await reached.promise;
  try {
    assert.deepEqual(await r.linked('link-two').add(candidate('two')), { ok: false, code: 'busy' });
  } finally {
    resume.resolve();
  }
  await assert.rejects(pending, { code: 'bad-passphrase' });
  assert.equal(r.app.active, true);
  assert.deepEqual(await r.adapter.readHeader(), header);
  assert.equal(await r.persisted(), encode([record('one')]));
  assert.equal(r.realLocal.getItem(VAULT_MARKER), '1');
});

test('late completion cannot publish a receipt after the captured lease is gone', async () => {
  const r = await rig();
  const reached = deferred(), resume = deferred();
  r.adapter.append = async (...args) => {
    await r.append(...args);
    reached.resolve();
    await resume.promise;
  };
  const pending = r.linked().add(candidate('one'));
  await reached.promise;
  try {
    await r.lease.release();
  } finally {
    resume.resolve();
  }
  assert.deepEqual(await pending, unconfirmed);
  assert.equal(r.app.local.getItem(key), null);
  assert.equal(await r.persisted(), encode([record('one')]));
  await assert.rejects(r.control.disable(passphrase), { code: 'no-exclusive' });
  assert.equal(r.realLocal.getItem(VAULT_MARKER), '1');
});

test('a reattached session invalidates the former receipt scope before append', async () => {
  const r = await rig();
  const reached = deferred(), resume = deferred();
  r.adapter.append = async (...args) => {
    reached.resolve();
    await resume.promise;
    await r.append(...args);
  };
  const pending = r.linked().add(candidate('one'));
  await reached.promise;
  try {
    r.app.detach();
    r.app.attach(r.session, { writer: true, lease: r.lease, adapter: r.adapter });
  } finally {
    resume.resolve();
  }
  assert.deepEqual(await pending, unconfirmed);
  assert.equal(r.app.local.getItem(key), null);
  assert.equal(await r.persisted(), null);
});

test('disable requires exact read-back of the plaintext identity copy before clearing the protected vault', async () => {
  const r = await rig();
  await r.linked().add(candidate('one'));
  const header = await r.adapter.readHeader();
  const log = await r.adapter.readLog();
  const set = r.realLocal.setItem;
  r.realLocal.setItem = (name, value) => { if (name !== key) set(name, value); };
  await assert.rejects(r.control.disable(passphrase), { code: 'identity-link-restore-unconfirmed' });
  assert.equal(r.app.active, true);
  assert.equal(r.realLocal.getItem(VAULT_MARKER), '1');
  assert.equal(r.realLocal.getItem(key), null);
  assert.deepEqual(await r.adapter.readHeader(), header);
  assert.deepEqual(await r.adapter.readLog(), log);
  r.realLocal.setItem = set;
  await r.control.disable(passphrase);
  assert.equal(r.realLocal.getItem(key), encode([record('one')]));
});

test('concurrent encrypted links return one success and bounded refusals across 20 rounds per actor count', { timeout: 30000 }, async () => {
  // A simultaneous writer either wins the transition or is told it is busy.
  // A retry for the same pair never appends again, and disable keeps the one link.
  for (const actors of [4, 8, 16]) {
    for (let repeat = 0; repeat < 20; repeat++) {
      const r = await rig();
      const writers = Array.from({ length: actors }, () => r.linked());
      const results = await Promise.all(writers.map(writer => writer.add(candidate('one'))));
      assert.equal(results.filter(result => result.status === 'linked').length, 1);
      assert.equal(results.filter(result => result.code === 'busy').length, actors - 1);
      assert.equal((await writers[0].add(candidate('one'))).status, 'already-linked');
      assert.equal((await r.adapter.readLog()).length, 1);
      await r.control.disable(passphrase);
      assert.equal(r.realLocal.getItem(key), encode([record('one')]));
    }
  }
});

test('legacy writes to the identity key cannot leave a raw copy while the vault is locked', async () => {
  const r = await rig();
  await r.linked().add(candidate('one'));
  r.session.lock();
  r.app.detach();
  r.app.local.setItem(key, encode([record('other')]));
  r.app.local.removeItem(key);
  assert.equal(r.realLocal.getItem(key), null);
  assert.equal(r.realLocal.getItem(VAULT_MARKER), '1');
  assert.equal(await r.persisted(), encode([record('one')]));
});

test('a receipt scope cannot be reused after its transition callback exits', async () => {
  const r = await rig();
  let escaped;
  await r.app.withIdentityLinkWrite({}, mode => { escaped = mode; });
  await assert.rejects(escaped.readDurable([key]), { code: 'authority' });
  await assert.rejects(escaped.putKV(key, null, encode([record('one')])), { code: 'authority' });
  assert.equal(await r.persisted(), null);
  assert.equal(r.app.local.getItem(key), null);
});

test('enable blocks a second page after snapshot capture, including a peer whose marker stays stale', async t => {
  const idb = createFakeIndexedDB();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: idb });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'indexedDB', previous);
    else delete globalThis.indexedDB;
  });
  const locks = createLockTable();
  const realLocal = memoryStorage(), ownerSession = memoryStorage();
  const peerLocal = Object.create(realLocal);
  peerLocal.getItem = name => name === VAULT_MARKER ? null : realLocal.getItem(name);
  const adapter = createMemoryAdapter();
  const owner = createAppStorage({ realLocal, realSession: ownerSession });
  const peer = createAppStorage({ realLocal: peerLocal, realSession: memoryStorage() });
  const ownerLocks = locks.page('owner'), peerLocks = locks.page('peer');
  const store = (app, pageLocks, id, waitMs = 10000) => createIdentityLinkStore({
    storage: app.local, vault: app, vaultAdapter: adapter, locks: pageLocks, newId: () => id, waitMs
  });
  assert.equal((await store(peer, peerLocks, 'link-before').add(candidate('before'))).status, 'linked');
  const before = encode([record('before')]);
  const control = createVaultControl({
    app: owner, adapter, realLocal, realSession: ownerSession, locks: ownerLocks, identityIndexedDB: idb,
    docs: { all: async () => [], put: async () => {} }, iterations: 1000, reload: () => {}
  });
  const reached = deferred(), resume = deferred();
  const writeHeader = adapter.writeHeader.bind(adapter);
  adapter.writeHeader = async (...args) => {
    reached.resolve();
    await resume.promise;
    return writeHeader(...args);
  };
  const enabling = control.enable(passphrase);
  await reached.promise;
  try {
    assert.equal(locks.heldBy(VAULT_WRITER_LOCK), 'owner');
    assert.equal(locks.heldBy('plc-connections'), 'owner');
    assert.deepEqual(await store(peer, peerLocks, 'link-late', 20).add(candidate('late')), { ok: false, code: 'busy' });
    assert.deepEqual(await store(peer, peerLocks, 'link-late', 20).read(), { ok: false, code: 'busy' });
    assert.equal(realLocal.getItem(key), before);
  } finally {
    resume.resolve();
  }
  await enabling;
  assert.equal(owner.local.getItem(key), before);
  assert.equal(peer.protected, false, 'the peer still sees an absent marker');
  assert.equal(realLocal.getItem(key), before, 'the owner retained the unencrypted copy');
  await owner.lease.release();
  owner.detach();
  assert.deepEqual(await store(peer, peerLocks, 'link-late').add(candidate('late')), { ok: false, code: 'vault-protected' });
  assert.deepEqual(await store(peer, peerLocks, 'link-late').read(), { ok: false, code: 'vault-protected' });
  const cold = await createVault({ adapter }).unlock(passphrase);
  assert.equal(cold.state.kv.get('l/' + key), before);
  cold.lock();
});

test('plain add, enable, encrypted add, disable and plain add survive reload without a stale digest', async t => {
  const idb = createFakeIndexedDB();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: idb });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'indexedDB', previous);
    else delete globalThis.indexedDB;
  });
  const table = createLockTable();
  const locks = table.page('main');
  const realLocal = memoryStorage(), realSession = memoryStorage();
  const adapter = createMemoryAdapter();
  const app = createAppStorage({ realLocal, realSession });
  const store = (vault, pageLocks) => createIdentityLinkStore({
    storage: vault.local, vault, vaultAdapter: adapter, locks: pageLocks,
    coordination: createIdentityLinkCoordination(vault.local, idb),
    newId: (() => {
      let index = 0;
      return () => 'link-' + ['before', 'encrypted', 'after'][index++];
    })()
  });
  const links = store(app, locks);
  const control = createVaultControl({
    app, adapter, realLocal, realSession, locks, identityIndexedDB: idb,
    docs: { all: async () => [], put: async () => {} }, iterations: 1000, reload: () => {}
  });
  assert.equal((await links.add(candidate('before'))).status, 'linked');
  await control.enable(passphrase);
  await control.removePlaintext();
  assert.equal((await links.add(candidate('encrypted'))).status, 'linked');
  assert.equal(realLocal.getItem(key), null);
  await control.disable(passphrase);
  assert.equal((await links.add(candidate('after'))).status, 'linked');
  const cold = createAppStorage({ realLocal, realSession: memoryStorage() });
  const read = await store(cold, table.page('reloaded')).read();
  assert.deepEqual(read, { ok: true, links: ['before', 'encrypted', 'after'].map(record) });
});

async function damageLatestIdentityScope(r) {
  await r.session.setKv('l/' + key, encode([record('latest')]));
  const latest = r.session.lastSeq;
  r.adapter.tamper((rows, put) => {
    const row = rows.find(record => record.seq === latest);
    put({ ...row, keyId: 'c:unavailable-owner' });
  });
}

test('the vault rejects identity writes under an owner key before storing any row', async () => {
  const r = await rig();
  const before = r.adapter.raw();
  for (const event of [{ t: 'kv.set', v: encode([record('one')]) }, { t: 'kv.del' }]) {
    await assert.rejects(r.session.append({ scope: 'c:owner', event: { ...event, k: 'l/' + key } }),
      { code: 'identity-link-scope' });
  }
  assert.deepEqual(r.adapter.raw(), before);
});

for (const hasPriorLink of [false, true]) {
  const visibleState = hasPriorLink ? 'an older link' : 'no link';
  test(`cold disable preserves the vault when replay skips a record and shows ${visibleState}`, async () => {
    const r = await rig();
    if (hasPriorLink) await r.linked().add(candidate('one'));
    const visible = hasPriorLink ? encode([record('one')]) : null;
    await damageLatestIdentityScope(r);
    await r.reopen();
    assert.equal(r.session.destroyedRecords, 0);
    assert.equal(r.session.damaged.length, 1);
    assert.equal(r.app.local.getItem(key), visible);

    const header = await r.adapter.readHeader();
    const log = await r.adapter.readLog();
    await assert.rejects(r.session.compact(), { code: 'vault-replay-incomplete' });
    await assert.rejects(r.control.disable(passphrase), { code: 'identity-link-unreconciled' });
    assert.deepEqual(await r.adapter.readHeader(), header);
    assert.deepEqual(await r.adapter.readLog(), log);
    assert.deepEqual(r.identityIndexedDB.log, []);
    assert.equal(r.realLocal.getItem(key), null);
    assert.equal(r.realLocal.getItem(VAULT_MARKER), '1');
  });
}

test('compaction racing disable preserves unreadable identity evidence', async () => {
  for (const actors of [4, 8, 16]) {
    for (let round = 0; round < 20; round++) {
      const r = await rig();
      await r.linked().add(candidate('one'));
      await damageLatestIdentityScope(r);
      await r.reopen();
      const before = r.adapter.raw();
      const start = deferred();
      const calls = Array.from({ length: actors }, (_, index) => start.promise.then(async () => {
        if (index === 0) return r.control.disable(passphrase);
        return r.session.compact();
      }));
      start.resolve();
      const results = await Promise.allSettled(calls);
      assert.equal(results[0].status, 'rejected');
      assert.equal(results[0].reason.code, 'identity-link-unreconciled');
      for (const result of results.slice(1)) {
        assert.equal(result.status, 'rejected');
        assert.equal(result.reason.code, 'vault-replay-incomplete');
      }
      assert.deepEqual(r.adapter.raw(), before);
      assert.deepEqual(r.identityIndexedDB.log, []);
      assert.equal(r.realLocal.getItem(key), null);
      assert.equal(r.realLocal.getItem(VAULT_MARKER), '1');
    }
  }
});

test('ordinary chat erasure still permits compaction and identity restore', async () => {
  const r = await rig();
  await r.linked().add(candidate('one'));
  await r.session.putThread('erased', { id: 'erased', title: 'Erase this' });
  await r.session.delThread('erased');
  await r.reopen();
  assert.equal(r.session.state.threads.has('erased'), false);
  await r.session.compact();
  await r.control.disable(passphrase);
  assert.equal(r.realLocal.getItem(key), encode([record('one')]));
  assert.equal(await r.adapter.readHeader(), null);
});

test('a newer identity format is refused before restore whether the raw copy is absent or equal', async () => {
  for (const previousRaw of [null, encode([record('one')])]) {
    const r = await rig();
    await r.linked().add(candidate('one'));
    if (previousRaw !== null) r.realLocal.setItem(key, previousRaw);
    r.realLocal.setItem('plc.formats.v1', JSON.stringify({ v: 1, formats: { [key]: 2 } }));
    const header = await r.adapter.readHeader();
    assert.deepEqual(r.identityIndexedDB.log, []);
    await assert.rejects(r.control.disable(passphrase), { code: 'identity-link-held' });
    assert.deepEqual(r.identityIndexedDB.log, [], 'the coordination target remained untouched');
    assert.equal(r.realLocal.getItem(key), previousRaw);
    assert.equal(r.realLocal.getItem(VAULT_MARKER), '1');
    assert.deepEqual(await r.adapter.readHeader(), header);
    assert.equal(r.app.active, true);
  }
});

test('disable leaves the vault protected when the plain coordination record cannot be staged', async () => {
  const r = await rig();
  await r.linked().add(candidate('one'));
  r.identityIndexedDB.open = () => {
    const request = { error: new Error('injected coordination failure') };
    queueMicrotask(() => request.onerror());
    return request;
  };
  await assert.rejects(r.control.disable(passphrase), { code: 'coordination-unavailable' });
  assert.equal(r.realLocal.getItem(key), null);
  assert.equal(r.realLocal.getItem(VAULT_MARKER), '1');
  assert.equal(r.app.active, true);
  assert.equal(await r.persisted(), encode([record('one')]));
});

test('disable refuses an unknown encrypted identity document format before making a raw copy', async () => {
  const r = await rig();
  const future = JSON.stringify({ format: 2, links: [], future: true });
  await r.session.setKv('l/' + key, future);
  await r.reopen();
  await assert.rejects(r.control.disable(passphrase), { code: 'identity-link-held' });
  assert.deepEqual(r.identityIndexedDB.log, []);
  assert.equal(r.realLocal.getItem(key), null);
  assert.equal(r.realLocal.getItem(VAULT_MARKER), '1');
  assert.equal(await r.persisted(), future);
});

test('plain reads take both locks before probing the header or reading local bytes', async () => {
  const table = createLockTable(), locks = table.page('reader');
  const raw = encode([record('one')]);
  const order = [];
  const storage = { setItem() { assert.fail('read may not write'); }, getItem(name) {
    assert.equal(name, key);
    assert.equal(table.heldBy(VAULT_WRITER_LOCK), 'reader');
    assert.equal(table.heldBy('plc-connections'), 'reader');
    order.push('storage');
    return raw;
  }};
  const vault = { active: false, protected: false, epoch: 1 };
  const links = createIdentityLinkStore({
    storage, vault, locks, coordination: null,
    vaultAdapter: { async readHeader() {
      assert.equal(table.heldBy(VAULT_WRITER_LOCK), 'reader');
      assert.equal(table.heldBy('plc-connections'), 'reader');
      order.push('header');
      return null;
    }}
  });
  assert.deepEqual(await links.read(), { ok: true, links: [record('one')] });
  assert.deepEqual(order, ['header', 'storage']);
  assert.equal(table.heldBy(VAULT_WRITER_LOCK), null);
  assert.equal(table.heldBy('plc-connections'), null);
});

test('plain read refuses failed durable authority and a change in epoch without reading stored link bytes', async () => {
  const storage = {
    getItem() { assert.fail('guarded reads may not touch the raw copy'); },
    setItem() { assert.fail('read may not write'); }
  };
  for (const code of ['vault-state-unconfirmed', 'authority', 'vault-protected']) {
    const vault = { active: false, protected: false, epoch: 1 };
    const links = createIdentityLinkStore({
      storage, vault, locks: createMemoryLocks(), coordination: null,
      vaultAdapter: { async readHeader() {
        if (code === 'vault-state-unconfirmed') throw new Error('injected read failure');
        if (code === 'authority') vault.epoch++;
        if (code === 'vault-protected') vault.protected = true;
        return null;
      }}
    });
    assert.deepEqual(await links.read(), { ok: false, code });
  }
});

test('a failing trusted vault probe refuses a plain write before touching coordination', async () => {
  const raw = memoryStorage();
  const app = createAppStorage({ realLocal: raw, realSession: memoryStorage() });
  const idb = createFakeIndexedDB();
  const links = createIdentityLinkStore({
    storage: app.local, vault: app, locks: createMemoryLocks(), coordination: createIdentityLinkCoordination(app.local, idb),
    vaultAdapter: { async readHeader() { throw new Error('injected read failure'); } }
  });
  assert.deepEqual(await links.add(candidate('one')), { ok: false, code: 'vault-state-unconfirmed' });
  assert.deepEqual(idb.log, []);
  assert.equal(raw.getItem(key), null);
});

test('a raw identity change while copying documents prevents the destructive clear', async () => {
  const r = await rig();
  await r.linked().add(candidate('one'));
  await r.session.putDoc('synthetic-doc', { id: 'synthetic-doc', title: 'A fixture document' });
  r.docs.put = async () => { r.realLocal.setItem(key, encode([record('outside')])); };
  const before = await r.adapter.readLog();
  await assert.rejects(r.control.disable(passphrase), { code: 'session-changed' });
  assert.equal(r.app.active, true);
  assert.equal(r.realLocal.getItem(VAULT_MARKER), '1');
  assert.equal(r.realLocal.getItem(key), encode([record('outside')]));
  assert.deepEqual(await r.adapter.readLog(), before);
  assert.equal(await r.persisted(), encode([record('one')]));
});

async function timedEncryptedStore(r) {
  const proof = await fixtureLinkProof(candidate('one'));
  let time = proof.link.linkedAt;
  const store = createRealIdentityLinkStore({
    storage: r.app.local, vault: r.app, now: () => time, locks: createMemoryLocks(),
    coordination: null, newId: () => 'link-one', vaultAdapter: r.adapter
  });
  return { store, proof, expire: () => { time = proof.validUntil; } };
}

test('encrypted expiry while queued refuses before the adapter can append', async () => {
  const r = await rig();
  const { store, proof, expire } = await timedEncryptedStore(r);
  const reached = deferred(), unblock = deferred(), queued = deferred();
  const setKv = r.session.setKv;
  r.session.setKv = (name, ...options) => {
    const pending = setKv(name, ...options);
    if (name === 'l/' + key) queued.resolve();
    return pending;
  };
  let attempts = 0;
  r.adapter.append = async (...args) => {
    if (++attempts === 1) {
      reached.resolve();
      await unblock.promise;
    }
    return r.append(...args);
  };
  const earlier = r.session.setKv('l/' + unrelatedKey, 'unrelated');
  await reached.promise;
  const pending = store.add(proof);
  try {
    await queued.promise;
    expire();
  } finally {
    unblock.resolve();
  }
  await earlier;
  assert.deepEqual(await pending, { ok: false, code: 'handoff-expired' });
  assert.equal(attempts, 1);
  assert.equal(await r.persisted(), null);
  assert.equal(r.app.local.getItem(key), null);
});

test('encrypted expiry at adapter activity is known-not-written', async () => {
  const r = await rig();
  const { store, proof, expire } = await timedEncryptedStore(r);
  const reached = deferred(), unblock = deferred();
  const before = await r.adapter.readLog();
  r.adapter.append = async (...args) => {
    reached.resolve();
    await unblock.promise;
    return r.append(...args);
  };
  const pending = store.add(proof);
  try {
    await reached.promise;
    expire();
  } finally {
    unblock.resolve();
  }
  assert.deepEqual(await pending, { ok: false, code: 'handoff-expired' });
  assert.deepEqual(await r.adapter.readLog(), before);
  assert.equal(await r.persisted(), null);
  assert.equal(r.app.local.getItem(key), null);
});

test('encrypted expiry after append preserves receipt, memory and visible mirror', async () => {
  const r = await rig();
  const { store, proof, expire } = await timedEncryptedStore(r);
  r.adapter.append = async (...args) => {
    const result = await r.append(...args);
    expire();
    return result;
  };
  assert.deepEqual(await store.add(proof), { ok: true, status: 'linked', link: record('one') });
  const expected = encode([record('one')]);
  assert.equal(await r.persisted(), expected);
  assert.equal(r.session.state.kv.get('l/' + key), expected);
  assert.equal(r.app.local.getItem(key), expected);
  assert.deepEqual(await store.add(proof), { ok: false, code: 'handoff-expired' });
});

test('an older vault reader preserves unfamiliar evidence, never restores it to plaintext, and unlink retires the pair', async () => {
  const r = await rig();
  const internal = 'meta/identityCorrespondence.v1';
  const pair = { linkIds: ['link-one', 'link-two'], opaque: 'synthetic evidence' };
  const raw = JSON.stringify({ format: 1, records: [pair] });
  const store = r.linked();
  await store.add(candidate('one'));
  await r.linked('link-two').add(candidate('two'));
  await r.session.setKv(internal, raw);
  await r.session.compact();
  await r.reopen();
  assert.equal(r.app.identityCorrespondence(), raw);
  assert.deepEqual(store.confirmations(), [pair]);
  assert.equal(JSON.stringify(r.app.snapshot()).includes(pair.opaque), false);
  r.app.detach();
  assert.deepEqual(store.confirmations(), []);
  await r.reopen();
  const outcomes = await Promise.all(Array.from({ length: 8 }, () => store.remove('link-one')));
  assert.equal(outcomes.filter(result => result.status === 'removed').length, 1);
  await r.reopen();
  assert.deepEqual(store.confirmations(), []);
  assert.equal(r.app.identityCorrespondence(), null);
  assert.deepEqual((await store.read()).links, [record('two')]);
  await r.session.setKv(internal, raw);
  await r.control.disable(passphrase);
  assert.equal(r.realLocal.getItem(internal), null);
  assert.equal(r.realLocal.getItem(key), encode([record('two')]));
});

test('only a current, verified pair can commit once across eight simultaneous confirmations', async () => {
  const { fixture } = await import('./helpers/correspondence.mjs');
  const { verifyCorrespondence } = await import('../chat/connections/correspondence.mjs');
  const { providers, links, entries, bundle, now } = fixture();
  const cache = { read: p => entries.find(entry => entry.id === p.id) };
  const proof = await verifyCorrespondence({ providers, links, cache, now, text: JSON.stringify(bundle) });
  assert.ok(proof);
  const r = await rig();
  await r.session.setKv('l/' + key, encode(links));
  await r.reopen();
  let clock = now;
  const store = createRealIdentityLinkStore({ storage: r.app.local, vault: r.app,
    now: () => clock, locks: createMemoryLocks(), coordination: null, vaultAdapter: r.adapter });
  assert.equal((await store.confirm(structuredClone(proof))).ok, false);
  clock = proof.validUntil;
  assert.equal((await store.confirm(proof)).ok, false);
  clock = now;
  const outcomes = await Promise.all(Array.from({length: 8}, () => store.confirm(proof)));
  assert.equal(outcomes.filter(result => result.ok).length, 1, JSON.stringify(outcomes));
  await r.reopen();
  assert.equal((await store.confirm(proof)).code, 'replayed');
  assert.deepEqual(store.confirmations().map(r => r.bundle), [bundle]);
  assert.equal(JSON.stringify(r.app.snapshot()).includes(proof.statementId), false);
  assert.equal(await r.persisted(), encode(links));
  assert.equal((await store.remove(links[0].id)).status, 'removed');
  assert.equal((await store.confirm(proof)).ok, false);
  await r.reopen();
  assert.deepEqual(store.confirmations(), []);
  assert.equal(r.app.identityCorrespondence(), null);
  assert.equal(await r.persisted(), encode(links.slice(1)));
  await r.control.disable(passphrase);
  assert.equal((await store.confirm(proof)).ok, false);
});

test('image provider writes have a single winner, never enter snapshots and are forgotten with credentials', async () => {
  const r = await rig();
  const saves = await Promise.allSettled(Array.from({length: 8}, (_, i) => r.app.saveImageProvider('synthetic-' + i)));
  assert.equal(saves.filter(result => result.status === 'fulfilled').length, 1);
  const chosen = 'synthetic-' + saves.findIndex(result => result.status === 'fulfilled');
  await r.reopen();
  assert.equal(r.app.imageProvider(), chosen);
  assert.equal(JSON.stringify(r.app.snapshot()).includes(chosen), false);
  r.app.setRememberKeys(false);
  assert.equal(r.app.imageProvider(), null);
  await r.app.flush();
  await r.reopen();
  assert.equal(r.session.state.kv.has('meta/imageProvider.v1'), false);
  await assert.rejects(r.app.saveImageProvider(chosen));
  r.app.setRememberKeys(true);
  await r.app.flush();
  await r.app.saveImageProvider(chosen);
  await r.control.disable(passphrase);
  assert.equal(r.app.imageProvider(), null);
  assert.equal(r.realLocal.getItem('meta/imageProvider.v1'), null);
  await assert.rejects(r.app.saveImageProvider(chosen));
});
