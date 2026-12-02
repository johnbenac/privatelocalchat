import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryLocks, createMemoryStorage } from '../chat/characters/character-store.mjs';
import { createIdentityLinkStore as createRealIdentityLinkStore, IDENTITY_LINKS_KEY as key } from '../chat/connections/link-store.mjs';
import { createCoordination, idbBackend, memoryBackend, sha256Hex } from '../chat/encounters/coordination.mjs';
import { createFakeIndexedDB } from './helpers/fake-indexeddb.mjs';
import { backing, tab, lockOnly } from './helpers/lagging-storage.mjs';
import { createFixtureIdentityLinkStore as createIdentityLinkStore, fixtureLinkProof, fixtureLinkTime } from './helpers/fixture-identity-links.mjs';

const database = 'plc-connections-coord';
const candidate = (subject, issuer = 'fixture') => ({ issuer, subject, linkedAt: fixtureLinkTime, via: 'handoff' });
const record = (subject, issuer) => ({ id: 'link-' + subject, ...candidate(subject, issuer) });
const absentVault = { readHeader: async () => null };
const plain = () => ({ active: false, protected: false, epoch: 1 });
const coordinate = (storage, backend, freshMs = 400) => createCoordination({
  backend, freshMs, keys: [key], read: id => storage.getItem(id)
});
const create = ({ storage, backend = memoryBackend(), coordination, locks = createMemoryLocks(),
  vault = plain(), newId = () => 'link-default' } = {}) => createIdentityLinkStore({
  storage, locks, vault, newId, vaultAdapter: absentVault, coordination: coordination ?? coordinate(storage, backend)
});
const encode = (links, extra = {}) => JSON.stringify({ format: 1, links, ...extra });

test('add and remove preserve unknown fields and unrelated keys and never accept extra handoff material', async () => {
  const storage = createMemoryStorage();
  const one = { ...record('existing'), extra: { opaque: true } };
  storage.setItem(key, encode([one], { future: { arbitrary: true } }));
  storage.setItem('another-feature', 'untouched value');
  const store = create({ storage, newId: () => 'link-new' });
  assert.deepEqual(await store.read(), { ok: true, links: [record('existing')] });
  const added = await store.add({ ...candidate('new'), name: 'discarded', assertion: 'discarded', token: 'discarded' });
  assert.deepEqual(added, { ok: true, status: 'linked', link: record('new') });
  const withAddition = encode([one, record('new')], { future: { arbitrary: true } });
  assert.equal(storage.getItem(key), withAddition);
  const duplicate = await store.add({ ...candidate('new'), linkedAt: fixtureLinkTime + 1 });
  assert.deepEqual(duplicate, { ok: true, status: 'already-linked', link: record('new') });
  assert.equal(storage.getItem(key), withAddition);
  assert.deepEqual(await store.remove('missing'), { ok: true, status: 'absent' });
  assert.equal(storage.getItem(key), withAddition);
  assert.deepEqual(await store.remove('link-new'), { ok: true, status: 'removed' });
  assert.equal(storage.getItem(key), encode([one], { future: { arbitrary: true } }));
  assert.equal((await store.remove('link-existing')).status, 'removed');
  assert.equal(storage.getItem(key), encode([], { future: { arbitrary: true } }));
  assert.equal(storage.getItem('another-feature'), 'untouched value');
});

test('a subject is local to its issuer, and another pair does not replace a full list', async () => {
  const storage = createMemoryStorage();
  const eight = Array.from({ length: 8 }, (_, i) => record('s' + i, 'issuer-' + i));
  storage.setItem(key, encode(eight));
  const store = create({ storage, newId: () => 'link-next' });
  assert.equal((await store.add(candidate('s1', 'issuer-1'))).status, 'already-linked');
  assert.deepEqual(await store.add(candidate('s1', 'another-issuer')), { ok: false, code: 'link-limit' });
  assert.equal(storage.getItem(key), encode(eight));
  await store.remove('link-s0');
  assert.equal((await store.add(candidate('s1', 'another-issuer'))).status, 'linked');
  assert.deepEqual((await store.read()).links.filter(link => link.subject === 's1').map(link => link.issuer), ['issuer-1', 'another-issuer']);
});

test('damaged, newer and oversized values are byte-identical after refusal', async () => {
  for (const [raw, code] of [
    ['', 'malformed'],
    ['{', 'malformed'],
    ['{"format":2,"links":[],"future":true}', 'newer-format'],
    [encode([record('dup'), { ...record('dup'), id: 'link-other' }]), 'malformed'],
    [encode([record('dup'), { ...record('other'), id: 'link-dup' }]), 'malformed'],
    [encode([{ ...record('bad'), linkedAt: -1 }]), 'malformed'],
    [encode([], { extra: 'é'.repeat(8192) }), 'too-large']
  ]) {
    const storage = createMemoryStorage();
    storage.setItem(key, raw);
    const store = create({ storage });
    assert.deepEqual(await store.read(), { ok: false, code });
    assert.deepEqual(await store.add(candidate('new')), { ok: false, code });
    assert.deepEqual(await store.remove('link-dup'), { ok: false, code });
    assert.equal(storage.getItem(key), raw);
  }
});

test('plain storage is unavailable while protected, active, blocked or read-only', async () => {
  const raw = encode([record('saved')]);
  for (const [state, code] of [
    [{ protected: true }, 'vault-protected'],
    [{ active: true }, 'vault-protected'],
    [{ readOnly: true }, 'read-only'],
    [{ blocked: [key] }, 'read-only'],
    [{ held: [{ key }] }, 'read-only']
  ]) {
    const storage = createMemoryStorage();
    storage.setItem(key, raw);
    const store = create({ storage, vault: { ...plain(), ...state } });
    assert.deepEqual(await store.add(candidate('new')), { ok: false, code });
    assert.deepEqual(await store.remove('link-saved'), { ok: false, code });
    if (code === 'vault-protected') assert.deepEqual(await store.read(), { ok: false, code });
    assert.equal(storage.getItem(key), raw);
  }
  const storage = createMemoryStorage();
  const unsupported = createIdentityLinkStore({ storage, vault: plain(), locks: null, coordination: null });
  assert.deepEqual(await unsupported.add(candidate('new')), { ok: false, code: 'unsupported' });
  const noProof = createIdentityLinkStore({ storage, vault: plain(), locks: createMemoryLocks(), coordination: null, vaultAdapter: absentVault });
  assert.deepEqual(await noProof.add(candidate('new')), { ok: false, code: 'no-coordination' });
  assert.equal(storage.getItem(key), null);
});

test('activation or protection before the write stops a plain mutation', async () => {
  for (const state of ['active', 'protected']) {
    const storage = createMemoryStorage();
    const vault = plain();
    const coordination = coordinate(storage, memoryBackend());
    const before = coordination.beforeWrite;
    coordination.beforeWrite = async phase => {
      const result = await before(phase);
      vault[state] = true;
      return result;
    };
    const store = create({ storage, coordination, vault });
    assert.deepEqual(await store.add(candidate('new')), { ok: false, code: 'vault-protected' });
    assert.equal(storage.getItem(key), null);
  }
});

async function race(tabs, repeat, control = false) {
  const shared = backing();
  const locks = createMemoryLocks();
  const idb = createFakeIndexedDB();
  const writers = Array.from({ length: tabs }, (_, i) => {
    const subject = 'subject-' + (i % 8);
    const storage = tab(shared, () => 6 + repeat % 5);
    const backend = idbBackend(idb, { name: database });
    const store = create({
      storage, backend, locks, newId: () => 'link-' + subject,
      coordination: control ? lockOnly() : coordinate(storage, backend)
    });
    return { subject, store };
  });
  const receipts = await Promise.all(writers.map(({ subject, store }) => store.add(candidate(subject))));
  const raw = shared.map.get(key);
  return { receipts, raw, document: JSON.parse(raw), freshness: await idbBackend(idb, { name: database }).get() };
}

for (const count of [4, 8, 16]) {
  test(`${count} parallel tabs preserve all committed links exactly once across 20 runs`, { timeout: 30000 }, async () => {
    const expected = Array.from({ length: Math.min(count, 8) }, (_, i) => record('subject-' + i));
    for (let repeat = 0; repeat < 20; repeat++) {
      const { receipts, raw, document, freshness } = await race(count, repeat);
      assert.deepEqual(receipts.map(({ ok, status }) => [ok, status]),
        Array.from({ length: count }, (_, i) => [true, i < 8 ? 'linked' : 'already-linked']));
      assert.deepEqual(document, { format: 1, links: expected });
      assert.equal(freshness.state, 'stable');
      assert.equal(freshness.keys[key], await sha256Hex(raw));
    }
  });
}

test('control with locks alone acknowledges links that are missing from the final list', async () => {
  const { receipts, document } = await race(8, 0, true);
  assert.equal(receipts.filter(out => out.status === 'linked').length, 8);
  assert.ok(document.links.length < 8);
});

test('parallel links, removals and reads observe whole records across 20 runs', { timeout: 30000 }, async () => {
  const originals = Array.from({ length: 4 }, (_, i) => record('old-' + i));
  const additions = Array.from({ length: 4 }, (_, i) => record('new-' + i));
  for (let repeat = 0; repeat < 20; repeat++) {
    const shared = backing();
    const source = tab(shared, () => 0);
    source.setItem(key, encode(originals));
    const locks = createMemoryLocks(), backend = memoryBackend();
    assert.equal((await coordinate(source, backend).acquire()).ok, true);
    const wholeViews = new Set([JSON.stringify(originals)]);
    const store = (newId, lag) => {
      const storage = tab(shared, lag);
      const setItem = storage.setItem;
      storage.setItem = (storedKey, value) => {
        setItem(storedKey, value);
        if (storedKey === key) wholeViews.add(JSON.stringify(JSON.parse(value).links));
      };
      return create({ storage, locks, backend, newId });
    };
    const readers = Array.from({ length: 4 }, () => store(undefined, () => 0));
    const jobs = [];
    for (let i = 0; i < 4; i++) {
      jobs.push(store(undefined, () => 7).remove(originals[i].id));
      jobs.push(store(() => additions[i].id, () => 7).add(candidate(additions[i].subject)));
      jobs.push(Promise.resolve().then(() => readers[i].read()));
    }
    const results = await Promise.all(jobs);
    for (let i = 0; i < 4; i++) {
      assert.deepEqual(results[3 * i], { ok: true, status: 'removed' });
      assert.equal(results[3 * i + 1].status, 'linked');
      const read = results[3 * i + 2];
      assert.equal(read.ok, true);
      assert.ok(wholeViews.has(JSON.stringify(read.links)), 'read an entire committed state');
    }
    assert.equal(wholeViews.size, 1 + originals.length + additions.length);
    const final = JSON.parse(shared.map.get(key)).links;
    assert.deepEqual(final.toSorted((left, right) => left.id.localeCompare(right.id)), additions);
  }
});

test('an unacknowledged write is never reported saved and a new tab can settle it', async () => {
  const shared = backing(), backend = memoryBackend(), locks = createMemoryLocks();
  const first = tab(shared, () => 0), second = tab(shared, () => 0);
  const broken = coordinate(first, backend);
  broken.ack = async () => ({ ok: false, code: 'coordination-unavailable' });
  const interrupted = create({ storage: first, coordination: broken, locks, newId: () => 'link-first' });
  assert.deepEqual(await interrupted.add(candidate('first')), { ok: false, code: 'unconfirmed' });
  assert.equal(backend.peek().state, 'open');
  const next = create({ storage: second, backend, locks, newId: () => 'link-second' });
  assert.equal((await next.add(candidate('second'))).status, 'linked');
  assert.equal(shared.map.get(key), encode([record('first'), record('second')]));
  assert.equal(backend.peek().state, 'stable');
});

test('a persistently stale tab never replaces another confirmed link', async () => {
  const shared = backing(), backend = memoryBackend(), locks = createMemoryLocks();
  const early = tab(shared, () => Infinity), current = tab(shared, () => 0);
  assert.equal(early.getItem(key), null);
  const winner = create({ storage: current, backend, locks, newId: () => 'link-first' });
  assert.equal((await winner.add(candidate('first'))).status, 'linked');
  const stale = create({ storage: early, coordination: coordinate(early, backend, 0), locks });
  assert.deepEqual(await stale.add(candidate('second')), { ok: false, code: 'stale-view' });
  assert.deepEqual(await stale.remove('link-first'), { ok: false, code: 'stale-view' });
  assert.equal(shared.map.get(key), encode([record('first')]));
});

test('only a genuine current proof enters the plain lock or coordination record', async () => {
  const storage = createMemoryStorage();
  const proof = await fixtureLinkProof(candidate('verified'));
  let requests = 0;
  const backend = memoryBackend();
  const store = createRealIdentityLinkStore({
    storage, vault: plain(), now: () => proof.validUntil, vaultAdapter: absentVault,
    locks: { request() { requests++; } }, coordination: coordinate(storage, backend)
  });
  for (const forged of [candidate('verified'), structuredClone(proof), {...proof, validUntil: proof.validUntil + 10}]) {
    assert.deepEqual(await store.add(forged), { ok: false, code: 'invalid-link' });
  }
  assert.deepEqual(await store.add(proof), { ok: false, code: 'handoff-expired' });
  assert.equal(requests, 0);
  assert.equal(backend.peek(), null);
  assert.equal(storage.getItem(key), null);
});

test('plain expiry during coordination refuses the new value and closes the intent', async () => {
  const storage = createMemoryStorage(), backend = memoryBackend();
  const proof = await fixtureLinkProof(candidate('verified'));
  let time = proof.link.linkedAt;
  const coordination = coordinate(storage, backend);
  const beforeWrite = coordination.beforeWrite;
  coordination.beforeWrite = async phase => {
    const result = await beforeWrite(phase);
    time = proof.validUntil;
    return result;
  };
  const store = createRealIdentityLinkStore({
    storage, vault: plain(), now: () => time, locks: createMemoryLocks(), coordination,
    newId: () => 'link-verified', vaultAdapter: absentVault
  });
  assert.deepEqual(await store.add(proof), { ok: false, code: 'handoff-expired' });
  assert.equal(storage.getItem(key), null);
  assert.equal(backend.peek().state, 'stable');
  assert.equal(backend.peek().keys[key], '-');
});

test('plain expiry after setItem preserves the confirmed coordination receipt', async () => {
  const storage = createMemoryStorage(), backend = memoryBackend();
  const proof = await fixtureLinkProof(candidate('verified'));
  let time = proof.link.linkedAt;
  const setItem = storage.setItem.bind(storage);
  storage.setItem = (name, value) => {
    setItem(name, value);
    time = proof.validUntil;
  };
  const store = createRealIdentityLinkStore({
    storage, vault: plain(), now: () => time, locks: createMemoryLocks(), coordination: coordinate(storage, backend),
    newId: () => 'link-verified', vaultAdapter: absentVault
  });
  assert.deepEqual(await store.add(proof), { ok: true, status: 'linked', link: record('verified') });
  assert.equal(storage.getItem(key), encode([record('verified')]));
  assert.equal(backend.peek().state, 'stable');
  assert.deepEqual(await store.add(proof), { ok: false, code: 'handoff-expired' });
});
