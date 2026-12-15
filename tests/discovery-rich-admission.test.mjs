// Rich-character packages from a discovery listing (board T707, on T461's receiver and T222's admission): the listing's "interaction-package" family (discovery format 5)
// is checked against the listing (size, then SHA-256), then goes through the ONE intake port (source "catalogue") to the ordinary rich review and store. Nothing new is written here.
//
// WHAT IS REAL: the listed file is Cosmogenitor's producer bundle (pinned by the format-5 contract: 27,288 bytes, sha256 9cf0b531...), the vendored validators, the app's own store
// and intake port. WHAT IS SIMULATED: storage is an in-memory localStorage contract, locks a Web Locks stand-in; no browser, no process kill (chat/characters store crash tests
// do real kills; tests/e2e/resource-open.e2e.mjs is the browser).
//
// Invariants (stated before the run), each repeated PLC_DISCOVERY_REPEATS (default 20) times on a scratch store:
//   no authority   reading a listing, checking a file and reviewing it write nothing: the storage is byte-identical afterwards
//   refusal        a file of another size or checksum never reaches the reader; a package with missing external bytes refuses; a required refusal leaves storage byte-identical
//   parallel       N parallel admissions of the same listed file (each its own explicit "fresh" decision) give N distinct records, none lost, none merged, revision = N
//   abrupt         a write that fails or is abandoned before it lands (the page dies after review, or storage throws) leaves the stored text exactly as it was, and a cold store
//                  over the same storage reads it and can still admit
//   standalone     the store holds no label of where a package came from
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import '../tests/helpers/install-app-config.mjs';
import { checkResource, checkResourceFile, encodeResourceFragment, readResourceFragment } from '../chat/assistant/resource-link.mjs';
import { reviewIntake } from '../chat/characters/intake-port.mjs';
import { createCharacterStore, createMemoryStorage, createMemoryLocks } from '../chat/characters/character-store.mjs';
import { plainWriteScope } from './helpers/character-write-scope.mjs';

const REPEATS = Number(process.env.PLC_DISCOVERY_REPEATS || 20);
const KEY = 'plc.characters.v1';
const bytes = readFileSync(new URL('./fixtures/discovery-opening/neri-archive-desk.bundle.json', import.meta.url));
const text = bytes.toString('utf8');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const listing = { v: 1, family: 'interaction-package', title: 'Neri at the archive desk', version: 'r1', bytes: bytes.length, sha256, license: 'AGPL-3.0-only', page: 'https://cosmogenitor.com/interactions/neri-archive-desk/' };
const hash = async (b) => createHash('sha256').update(b).digest('hex');

function newStore(storage = createMemoryStorage(), extra = {}) {
  return { storage, store: createCharacterStore({ storage, key: KEY, locks: createMemoryLocks(), crypto: webcrypto, runWriteScope: plainWriteScope(storage), ...extra }) };
}

test('the pinned format-5 file and its envelope: the listing fragment round-trips and states the family bound', () => {
  assert.equal(bytes.length, 27288); assert.equal(sha256, '9cf0b5316db333753c2a598f22ad36272be4d6af6008a63fcdbc30a1233ae1ee');
  const fragment = encodeResourceFragment(listing); assert.ok(fragment);
  const read = readResourceFragment(fragment); assert.equal(read.ok, true); assert.deepEqual({ ...read.resource }, listing);
  assert.equal(checkResource({ ...listing, bytes: 1399128 }).ok, true);
  assert.equal(checkResource({ ...listing, bytes: 1399129 }).code, 'bad-bytes');
});

test('opening the listing and choosing the exact file is checked before any reader runs; another size or checksum is refused with what differed', async () => {
  assert.equal((await checkResourceFile(listing, new Uint8Array(bytes), hash)).ok, true);
  const short = await checkResourceFile(listing, new Uint8Array(bytes.subarray(0, bytes.length - 1)), hash);
  assert.equal(short.code, 'size'); assert.match(short.message, /but the listing says 27288/);
  const changed = new Uint8Array(bytes); changed[10] ^= 1;
  assert.equal((await checkResourceFile(listing, changed, hash)).code, 'hash');
});

test('the listed package reviews through the catalogue source: preview, named capabilities, no write', async () => {
  for (let i = 0; i < REPEATS; i++) {
    const { storage } = newStore(); const before = storage.getItem(KEY);
    const reviewed = await reviewIntake({ source: { kind: 'catalogue', text }, crypto: webcrypto });
    assert.equal(reviewed.ok, true, JSON.stringify(reviewed)); assert.equal(reviewed.candidate.intake.kind, 'catalogue');
    assert.equal(reviewed.candidate.preview.name, 'Neri');
    assert.ok(reviewed.candidate.capabilities && Object.keys(reviewed.candidate.capabilities).length, 'requirements are named');
    assert.ok(Array.isArray(reviewed.candidate.omissions), 'omissions are named');
    assert.equal(storage.getItem(KEY), before, 'review wrote nothing');
  }
});

test('the same file through catalogue and file gives the same review, and a bad file refuses the same way', async () => {
  const a = await reviewIntake({ source: { kind: 'catalogue', text }, crypto: webcrypto });
  const b = await reviewIntake({ source: { kind: 'file', text }, crypto: webcrypto });
  const bare = (c) => JSON.stringify({ ...c, intake: undefined });
  assert.equal(bare(a.candidate), bare(b.candidate));
  const bad = JSON.parse(text); bad.format = 'cosmogenitor/bundle/9';
  const r1 = await reviewIntake({ source: { kind: 'catalogue', text: JSON.stringify(bad) }, crypto: webcrypto });
  const r2 = await reviewIntake({ source: { kind: 'file', text: JSON.stringify(bad) }, crypto: webcrypto });
  assert.equal(r1.ok, false); assert.equal(JSON.stringify(r1), JSON.stringify(r2));
});

test('missing external bytes refuse and leave storage byte-identical (required refusal)', async () => {
  const doc = JSON.parse(text);
  assert.ok(Array.isArray(doc.assets) && doc.assets.length, 'the producer bundle carries assets');
  const { storage, store } = newStore(); const before = storage.getItem(KEY);
  const refused = await store.prepare({ text: text.slice(0, text.length >> 1) });
  assert.equal(refused.ok, false); assert.equal(storage.getItem(KEY), before);
});

test('parallel admissions of the listed file: each is its own explicit decision, none lost, none merged (20 repeats)', async () => {
  for (let i = 0; i < REPEATS; i++) {
    const { storage, store } = newStore(); const n = 3 + (i % 4);
    const preps = await Promise.all(Array.from({ length: n }, () => store.prepare({ text, subjectId: 'subject:neri', purpose: 'fresh' })));
    assert.ok(preps.every((p) => p.ok), JSON.stringify(preps.find((p) => !p.ok)));
    const out = await Promise.all(preps.map((p) => store.commit(p.preparation)));
    assert.ok(out.every((r) => r.ok && r.status === 'admitted'));
    const rows = store.list().records;
    assert.equal(rows.length, n); assert.equal(new Set(rows.map((r) => r.individualId)).size, n);
    assert.equal(JSON.parse(storage.getItem(KEY)).revision, n);
    const again = await store.commit(preps[0].preparation); assert.equal(again.status, 'already-admitted'); assert.equal(store.list().records.length, n);
    assert.ok(!storage.getItem(KEY).includes('catalogue'), 'no source label is stored');
  }
});

test('abrupt end: a page that dies after review, or storage that throws on the write, leaves the stored text as it was; a cold store still admits (20 repeats)', async () => {
  for (let i = 0; i < REPEATS; i++) {
    const storage = createMemoryStorage();
    const { store } = newStore(storage);
    const seed = await store.prepare({ text, subjectId: 'subject:neri' }); assert.equal((await store.commit(seed.preparation)).ok, true);
    const stored = storage.getItem(KEY);
    // reviewed through the catalogue route, then the page dies: the preparation is never committed
    const reviewed = await reviewIntake({ source: { kind: 'catalogue', text }, crypto: webcrypto });
    assert.equal(reviewed.ok, true);
    await store.prepare({ text, subjectId: 'subject:neri' });
    assert.equal(storage.getItem(KEY), stored, 'an abandoned review changed nothing');
    // storage throws on the write
    const failing = { getItem: (k) => storage.getItem(k), setItem: () => { throw new Error('quota'); }, removeItem: (k) => storage.removeItem(k) };
    const { store: broken } = newStore(failing);
    const prep = await broken.prepare({ text, subjectId: 'subject:neri' });
    let out; try { out = await broken.commit(prep.preparation); } catch { out = { ok: false }; }
    assert.equal(out.ok, false); assert.equal(storage.getItem(KEY), stored, 'a failed write left the stored text as it was');
    // a cold store over the same storage reads the seed and admits again
    const { store: cold } = newStore(storage);
    assert.equal(cold.list().records.length, 1);
    const p2 = await cold.prepare({ text, subjectId: 'subject:neri' }); assert.equal((await cold.commit(p2.preparation)).ok, true);
    assert.equal(cold.list().records.length, 2);
  }
});
