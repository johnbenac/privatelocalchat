// The intake port (chat/characters/intake-port.mjs, board task T1648 from the T222 independent reading) and the gaps that reading found by mutation:
//   * one package through every source gives the same review; the source kind is provenance only and never stored;
//   * a link carries no bytes (stated, refused), a store source reopens through the same validators, an unknown source refuses;
//   * a package naming several characters refuses with the options, and is accepted when one is chosen;
//   * the copy's stale-version check at prepare AND inside the lock (each alone and both), id-collision, the unsafe-text preview and a credential-named field through BOTH routes.
// Real producer bundles, the real validators, an in-memory storage with the localStorage contract and a Web Locks stand-in that really excludes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import { reviewIntake, INTAKE_SOURCES } from '../chat/characters/intake-port.mjs';
import { reviewCharacterPackageFile, encodeCharacterFragment } from '../chat/characters/character-package.mjs';
import { createCharacterStore, createMemoryStorage, createMemoryLocks } from '../chat/characters/character-store.mjs';
import { plainWriteScope } from './helpers/character-write-scope.mjs';
import { openAuthored, exportAuthored } from '../vendor/authored-profiles/authored-profiles/index.mjs';

const fx = new URL('./fixtures/characters/', import.meta.url);
const bundle = (n) => readFileSync(new URL(`examples/${n}.bundle.json`, fx), 'utf8');
const sha = (b) => 'sha256:' + createHash('sha256').update(b).digest('hex');
const canonical = (v) => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v;
function reroot(b) { const { root, assets, ...rest } = b; const meta = { ...JSON.parse(JSON.stringify(rest)), assets: assets.map(({ data, ...d }) => d) }; b.root = sha(new TextEncoder().encode(JSON.stringify(canonical(meta)))); return JSON.stringify(b); }
const KEY = 'plc.characters.v1';
function newStore(extra = {}) {
  const storage = createMemoryStorage();
  const store = createCharacterStore({ storage, key: KEY, locks: createMemoryLocks(), crypto: webcrypto, runWriteScope: plainWriteScope(storage), now: (() => { let t = 1000; return () => ++t; })(), ...extra });
  return { storage, store };
}
const withoutIntake = (candidate) => JSON.stringify({ ...candidate, intake: undefined });

test('the port knows exactly five sources, each frozen with what it supplies', () => {
  assert.deepEqual(Object.keys(INTAKE_SOURCES).sort(), ['catalogue', 'file', 'link', 'peer', 'store']);
  assert.ok(Object.isFrozen(INTAKE_SOURCES) && Object.values(INTAKE_SOURCES).every(Object.isFrozen));
  assert.equal(INTAKE_SOURCES.link.supplies, 'hash'); assert.match(INTAKE_SOURCES.link.bytes, /no bytes/);
});

test('the same package text through file, catalogue and peer gives the same review; the kind is provenance only', async () => {
  const text = bundle('neri');
  const results = {};
  for (const kind of ['file', 'catalogue', 'peer']) { results[kind] = await reviewIntake({ source: { kind, text }, crypto: webcrypto }); assert.equal(results[kind].ok, true, kind); assert.equal(results[kind].candidate.intake.kind, kind); }
  assert.equal(withoutIntake(results.catalogue.candidate), withoutIntake(results.file.candidate));
  assert.equal(withoutIntake(results.peer.candidate), withoutIntake(results.file.candidate));
  // the same refusals too: a tampered package is refused identically whatever the source
  const bad = JSON.parse(text); bad.root = bad.root.slice(0, -1) + (bad.root.endsWith('0') ? '1' : '0');
  const refused = {};
  for (const kind of ['file', 'catalogue', 'peer']) refused[kind] = await reviewIntake({ source: { kind, text: JSON.stringify(bad) }, crypto: webcrypto });
  assert.equal(refused.file.ok, false); assert.deepEqual(refused.catalogue, refused.file); assert.deepEqual(refused.peer, refused.file);
});

test('the source kind never reaches the stored record, the identity or the purpose', async () => {
  const stored = {};
  for (const sourceKind of ['file', 'catalogue', 'peer']) {
    const { store, storage } = newStore();
    const p = await store.prepare({ text: bundle('bex'), sourceKind });
    assert.equal(p.ok, true, sourceKind); assert.equal((await store.commit(p.preparation)).ok, true);
    const raw = storage.getItem(KEY);
    assert.ok(!raw.includes('catalogue') && !raw.includes('"peer"') && !raw.includes('intake'), 'no source label is stored (' + sourceKind + ')');
    const rec = JSON.parse(raw).records[0];
    assert.equal(rec.origin.route, 'file'); assert.equal(rec.origin.purpose, 'fresh'); assert.match(rec.individualId, /^individual:[0-9a-f-]{36}$/);
    stored[sourceKind] = { source: rec.source, preview: rec.preview, structured: rec.structured };
  }
  assert.deepEqual(stored.catalogue, stored.file); assert.deepEqual(stored.peer, stored.file);
});

test('an unknown source, a text source without text and a store source without a record refuse before any package work', async () => {
  for (const source of [undefined, null, {}, { kind: 'carrier-pigeon', text: bundle('minimal') }, { kind: 'constructor', text: bundle('minimal') }, { kind: '__proto__' }]) {
    const r = await reviewIntake({ source, crypto: webcrypto }); assert.equal(r.ok, false); assert.equal(r.code, 'source', JSON.stringify(source));
  }
  assert.equal((await reviewIntake({ source: { kind: 'file' }, crypto: webcrypto })).code, 'not-json');
  assert.equal((await reviewIntake({ source: { kind: 'peer', text: 7 }, crypto: webcrypto })).code, 'not-json');
  assert.equal((await reviewIntake({ source: { kind: 'store' }, crypto: webcrypto })).code, 'source');
  const { store } = newStore();
  assert.equal((await store.prepare({ text: bundle('minimal'), sourceKind: 'link' })).code, 'source', 'the store takes only a text kind with text');
  assert.equal((await store.prepare({ text: bundle('minimal'), sourceKind: 'store' })).code, 'source');
  assert.equal((await store.prepare({ text: bundle('minimal'), sourceKind: 'hash' })).code, 'source');
});

test('a link carries no bytes: a package with resources refuses, one without is accepted, and no link means null', async () => {
  const small = JSON.parse(bundle('minimal')); small.assets = [{ hash: 'sha256:' + 'a'.repeat(64), size: 3, status: 'inline', data: 'AAAA' }];
  const withBytes = await reviewIntake({ source: { kind: 'link', hash: encodeCharacterFragment(reroot(small)) }, crypto: webcrypto });
  assert.equal(withBytes.ok, false); assert.equal(withBytes.code, 'fragment-assets'); assert.match(withBytes.message, /cannot carry resource bytes/);
  const tooLong = await reviewIntake({ source: { kind: 'link', hash: encodeCharacterFragment(bundle('neri')) }, crypto: webcrypto });
  assert.equal(tooLong.ok, false); assert.equal(tooLong.code, 'too-large', 'a package with its resources is too long for an address as well');
  assert.equal(await reviewIntake({ source: { kind: 'link', hash: '#nothing=here' }, crypto: webcrypto }), null);
  const minimalBundle = JSON.parse(bundle('minimal'));
  if (minimalBundle.assets.every((a) => a.status === 'missing' && a.data === undefined)) {
    const ok = await reviewIntake({ source: { kind: 'link', hash: encodeCharacterFragment(bundle('minimal')) }, crypto: webcrypto });
    assert.equal(ok.ok, true); assert.equal(ok.candidate.intake.kind, 'link'); assert.equal(ok.candidate.route, 'fragment');
  }
});

test('a store source reopens a saved record through the same validators, with the bytes it holds', async () => {
  const { store } = newStore();
  const p = await store.prepare({ text: bundle('neri') }); const c = await store.commit(p.preparation);
  const { record } = store.get(c.individualId);
  const r = await reviewIntake({ source: { kind: 'store', stored: record.source }, subjectId: record.subject.id, crypto: webcrypto });
  assert.equal(r.ok, true); assert.equal(r.candidate.intake.kind, 'store'); assert.equal(r.candidate.route, 'stored');
  for (const res of r.candidate.resources) assert.equal(r.candidate.resourceBytes(res.sha256).length, res.size);
  const damaged = JSON.parse(JSON.stringify(record.source)); damaged.bytes[0].data = damaged.bytes[0].data.slice(0, -4) + 'AAAA';
  assert.equal((await reviewIntake({ source: { kind: 'store', stored: damaged }, subjectId: record.subject.id, crypto: webcrypto })).ok, false, 'damaged held bytes never pass');
});

test('a package naming two characters refuses with the options and is accepted when one is chosen (the chooser in the UI relies on this)', async () => {
  const b = JSON.parse(bundle('neri')); b.selection = { kind: 'subject', ids: ['subject:neri', 'subject:neri-harbour'] };
  const text = reroot(b);
  const refused = await reviewIntake({ source: { kind: 'file', text }, crypto: webcrypto });
  assert.equal(refused.ok, false); assert.equal(refused.code, 'subject');
  const options = refused.errors.filter((e) => e.code === 'subject-option');
  assert.deepEqual(options.map((o) => o.path).sort(), ['subject:neri', 'subject:neri-harbour'], 'only the selected characters are offered: the dependency subject (a place) is carried but not offered');
  const chosen = await reviewIntake({ source: { kind: 'file', text }, subjectId: 'subject:neri', crypto: webcrypto });
  assert.equal(chosen.ok, true); assert.equal(chosen.candidate.subject.id, 'subject:neri');
  const other = await reviewIntake({ source: { kind: 'file', text }, subjectId: options.find((o) => o.path !== 'subject:neri').path, crypto: webcrypto });
  assert.notEqual(other.ok && other.candidate.subject.id, 'subject:neri', 'the other character is not silently the first');
  assert.equal((await reviewIntake({ source: { kind: 'file', text }, subjectId: 'subject:nobody', crypto: webcrypto })).code, 'subject');
});

// ---- the gaps the reading found by mutation ----

test('copy staleness is checked at prepare: a copy asked of an older version refuses and writes nothing (M33)', async () => {
  const { store, storage } = newStore();
  const p = await store.prepare({ text: bundle('neri') }); const a = (await store.commit(p.preparation)).individualId;
  const u = await store.prepare({ text: bundle('bex'), purpose: 'update', target: { individualId: a, recordVersion: 1 } }); assert.equal((await store.commit(u.preparation)).recordVersion, 2);
  const before = storage.getItem(KEY);
  const stale = await store.prepare({ purpose: 'copy', source: { individualId: a, recordVersion: 1 } });
  assert.equal(stale.ok, false); assert.equal(stale.code, 'stale'); assert.equal(stale.currentVersion, 2);
  assert.equal(storage.getItem(KEY), before);
});

test('copy staleness is checked again inside the lock: a record changed between prepare and commit refuses and writes nothing (M34)', async () => {
  const { store, storage } = newStore();
  const p = await store.prepare({ text: bundle('neri') }); const a = (await store.commit(p.preparation)).individualId;
  const copy = await store.prepare({ purpose: 'copy', source: { individualId: a, recordVersion: 1 } }); assert.equal(copy.ok, true);
  const u = await store.prepare({ text: bundle('bex'), purpose: 'update', target: { individualId: a, recordVersion: 1 } }); assert.equal((await store.commit(u.preparation)).ok, true);
  const before = storage.getItem(KEY);
  const out = await store.commit(copy.preparation);
  assert.equal(out.ok, false); assert.equal(out.code, 'stale'); assert.equal(out.currentVersion, 2);
  assert.equal(storage.getItem(KEY), before, 'nothing written');
  assert.equal(JSON.parse(before).records.length, 1, 'no copy exists');
  // control: a copy prepared at the current version commits
  const fresh = await store.prepare({ purpose: 'copy', source: { individualId: a, recordVersion: 2 } });
  assert.equal((await store.commit(fresh.preparation)).status, 'copied');
});

test('a copy of a character removed between prepare and commit refuses as gone, never as a copy of nothing', async () => {
  const { store } = newStore();
  const p = await store.prepare({ text: bundle('minimal') }); const a = (await store.commit(p.preparation)).individualId;
  const copy = await store.prepare({ purpose: 'copy', source: { individualId: a, recordVersion: 1 } });
  assert.equal((await store.remove({ individualId: a, recordVersion: 1 })).ok, true);
  const out = await store.commit(copy.preparation); assert.equal(out.ok, false); assert.equal(out.code, 'gone');
});

test('a local reference drawn twice is refused as a collision, nothing is changed (M25)', async () => {
  const seq = ['11111111-aaaa-bbbb-cccc-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', '11111111-aaaa-bbbb-cccc-000000000001', 'bbbbbbbb-0000-0000-0000-00000000000b'];
  let i = 0;
  const crypto = { subtle: webcrypto.subtle, getRandomValues: (a) => webcrypto.getRandomValues(a), randomUUID: () => seq[i++ % seq.length] };
  const { store, storage } = newStore({ crypto });
  const one = await store.prepare({ text: bundle('minimal') }); assert.equal((await store.commit(one.preparation)).ok, true);
  const two = await store.prepare({ text: bundle('bex') }); assert.equal(two.ok, true);
  const before = storage.getItem(KEY);
  const out = await store.commit(two.preparation);
  assert.equal(out.ok, false); assert.equal(out.code, 'id-collision');
  assert.equal(storage.getItem(KEY), before); assert.equal(JSON.parse(before).records.length, 1);
});

test('a text resource with control or bidirectional characters is never shown as text (M37)', async () => {
  const opened = await openAuthored(bundle('neri'), { crypto: webcrypto });
  const doc = JSON.parse(JSON.stringify(opened.document));
  const card = doc.assets.find((a) => a.mediaType === 'text/plain');
  const hasherFactory = () => { const h = createHash('sha256'); return { update: (c) => { h.update(c); }, digest: () => new Uint8Array(h.digest()) }; };
  const variants = { control: new TextEncoder().encode('card \u0001 text'), bidi: new TextEncoder().encode('card ‮ reversed'), notUtf8: new Uint8Array([0xc3, 0x28, 0x41]), clean: new TextEncoder().encode('a clean card') };
  const seen = {};
  for (const [name, bytes] of Object.entries(variants)) {
    const d = JSON.parse(JSON.stringify(doc)); const c = d.assets.find((a) => a.id === card.id);
    c.sha256 = sha(bytes); c.size = bytes.length;
    const held = new Map(opened.inlineBytes); held.set(c.sha256, bytes);
    const out = await exportAuthored(d, opened.registry, { selection: opened.selection, visibility: opened.visibility, audience: opened.audience, byteMode: 'inline', readAsset: async (h) => held.get(h), hasherFactory, crypto: webcrypto });
    const r = await reviewCharacterPackageFile(JSON.stringify(out), { crypto: webcrypto });
    assert.equal(r.ok, true, name + ': the package itself is valid; only the preview is withheld');
    seen[name] = r.candidate.resources.find((x) => x.id === card.id).preview;
    assert.equal(r.candidate.resourceBytes(c.sha256).length, bytes.length, name + ': the bytes are still kept exactly');
  }
  assert.deepEqual(seen.control, { kind: 'refused-text', reason: 'unsafe-characters' });
  assert.deepEqual(seen.bidi, { kind: 'refused-text', reason: 'unsafe-characters' });
  assert.deepEqual(seen.notUtf8, { kind: 'refused-text', reason: 'not-utf-8' });
  assert.deepEqual(seen.clean, { kind: 'text', text: 'a clean card' });
});

test('a credential-named field is refused through the file route AND the link route, with nothing admitted', async () => {
  const cases = { 'top-level apiKey': (b) => { b.apiKey = 'sk-secret'; }, 'subject apiKey': (b) => { b.content.subjects[0].apiKey = 'sk-secret'; } };
  for (const [name, edit] of Object.entries(cases)) {
    const b = JSON.parse(bundle('minimal')); edit(b); const text = reroot(b);
    const viaFile = await reviewIntake({ source: { kind: 'file', text }, crypto: webcrypto });
    const viaLink = await reviewIntake({ source: { kind: 'link', hash: encodeCharacterFragment(text) }, crypto: webcrypto });
    assert.equal(viaFile.ok, false, name + ' (file)'); assert.equal(viaLink.ok, false, name + ' (link)');
    const { store, storage } = newStore();
    assert.equal((await store.prepare({ text })).ok, false); assert.equal((await store.prepare({ hash: encodeCharacterFragment(text) })).ok, false);
    assert.equal(storage.getItem(KEY), null, 'nothing was stored');
  }
  // control: the same package without the credential field is admitted by both routes' validators
  assert.equal((await reviewIntake({ source: { kind: 'file', text: bundle('minimal') }, crypto: webcrypto })).ok, true);
});
