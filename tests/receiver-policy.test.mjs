// The saved sharing policy for receiving individuals (chat/context/receiver-policy.mjs) and the documents gatherer (chat/context/receiver-documents.mjs).
// Synthetic data only. The store tests use an in-memory storage and a lock stand-in that runs callbacks one after another (what navigator.locks does within one lock name); real tabs are
// covered by tests/e2e/receiver-policy.e2e.mjs.
//
// INVARIANTS stated for the shared state (the key plc.receiverPolicy.v1), checked in the interleaving and recovery tests below:
//   I1 the stored value is at every observable moment either absent or a complete format-1 policy (never torn, never another shape);
//   I2 every edit that reported ok is in the final value unless a LATER edit of the same field replaced it (no lost update across tabs);
//   I3 an edit that reported not-ok left the value exactly as it was;
//   I4 after any failed write the next edit works from the last good value.
import test from 'node:test';
import assert from 'node:assert/strict';
import { KEY, FORMAT, MAX_HANDLES, STANDING_CHOICES, PERSONAL, defaultPolicy, parsePolicy, serialize, applyEdit, composerPolicy, describePolicy, summarizeComposition, createReceiverPolicyStore } from '../chat/context/receiver-policy.mjs';
import { createReceiverDocuments, MAX_DOCUMENT_CHARS } from '../chat/context/receiver-documents.mjs';
import { memStorage, fakeLocks } from './helpers/encounters-env.mjs';

const rng = (seed) => () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const tick = () => new Promise((r) => setImmediate(r));

test('the default policy is the safe one and reads as such in words', () => {
  const p = defaultPolicy();
  assert.deepEqual(composerPolicy(p), { personal: { memory: false, preferences: false, systemPrompt: false }, legacyTranscript: 'exclude', handleMap: {} });
  const told = describePolicy(p).filter((l) => l.told).map((l) => l.id);
  assert.deepEqual(told, ['transcript']);
  assert.match(describePolicy(p).find((l) => l.id === 'memory').text, /not shared/);
  assert.match(describePolicy(p).find((l) => l.id === 'legacy').text, /left out/);
});

test('parsePolicy: absent, damaged and newer values; unknown and invalid fields fall back to the safe default', () => {
  assert.deepEqual(parsePolicy(null).policy, defaultPolicy());
  assert.equal(parsePolicy(null).stored, false);
  for (const raw of ['{', '[]', '"x"', '7']) { const r = parsePolicy(raw); assert.equal(r.ok, true); assert.equal(r.damaged, true); assert.deepEqual(r.policy, defaultPolicy()); }
  const newer = parsePolicy(JSON.stringify({ v: 2, personal: { memory: true } }));
  assert.equal(newer.ok, false); assert.equal(newer.blocked, true);
  const odd = parsePolicy(JSON.stringify({ v: 1, legacyTranscript: 'yes', personal: { memory: 'true', preferences: 1, systemPrompt: true, extra: true }, standings: ['recorded', 'nope', 'recorded'], handleMap: { ' ': 'p1', a: 5, b: 'p2' }, other: 1 }));
  assert.equal(odd.policy.legacyTranscript, 'exclude');
  assert.deepEqual(odd.policy.personal, { memory: false, preferences: false, systemPrompt: true });
  assert.deepEqual(odd.policy.standings, ['recorded']);
  assert.deepEqual(Object.entries(odd.policy.handleMap), [['b', 'p2']]);
  assert.equal(odd.damaged, true);
  assert.equal(parsePolicy(JSON.stringify({ v: 1, standings: 'all' })).policy.standings, null, 'a standings value that is not a list means every kind');
});

test('a handle is kept exactly as supplied, a blank one names nobody, and __proto__ is an own key that pollutes nothing', () => {
  let p = defaultPolicy();
  p = applyEdit(p, { kind: 'handle', handle: ' Mira ', participant: 'p1' });
  assert.deepEqual(Object.keys(p.handleMap), [' Mira '], 'not trimmed');
  for (const handle of ['', '   ', '\t\n']) assert.throws(() => applyEdit(p, { kind: 'handle', handle, participant: 'p1' }), { code: 'handle-blank' });
  p = applyEdit(p, { kind: 'handle', handle: '__proto__', participant: 'p2' });
  assert.equal(Object.hasOwn(p.handleMap, '__proto__'), true);
  assert.equal(({}).p2, undefined); assert.equal(Object.getPrototypeOf(p.handleMap), null);
  const round = parsePolicy(serialize(p)).policy;
  assert.equal(Object.hasOwn(round.handleMap, '__proto__'), true); assert.equal(round.handleMap['__proto__'], 'p2');
  assert.equal(({}).polluted, undefined);
  assert.equal(composerPolicy(round).handleMap[' Mira '], 'p1');
});

test('applyEdit: every kind, invalid edits refused with plain messages, the input never changed', () => {
  const base = defaultPolicy(); const before = serialize(base);
  assert.equal(applyEdit(base, { kind: 'legacy', value: 'include' }).legacyTranscript, 'include');
  assert.throws(() => applyEdit(base, { kind: 'legacy', value: 'maybe' }), { code: 'edit' });
  for (const [id] of PERSONAL) assert.equal(applyEdit(base, { kind: 'personal', name: id, value: true }).personal[id], true);
  assert.throws(() => applyEdit(base, { kind: 'personal', name: 'nope', value: true }), { code: 'edit' });
  assert.throws(() => applyEdit(base, { kind: 'personal', name: 'memory', value: 'yes' }), { code: 'edit' });
  assert.deepEqual(applyEdit(base, { kind: 'standings', value: ['recorded', 'recorded'] }).standings, ['recorded']);
  assert.equal(applyEdit(applyEdit(base, { kind: 'standings', value: [] }), { kind: 'standings', value: null }).standings, null);
  assert.throws(() => applyEdit(base, { kind: 'standings', value: ['legacy'] }), { code: 'edit' });
  assert.throws(() => applyEdit(base, { kind: 'handle', handle: 'a', participant: '' }), { code: 'handle-participant' });
  assert.throws(() => applyEdit(base, { kind: 'handle', handle: 'x'.repeat(121), participant: 'p' }), { code: 'handle-long' });
  assert.throws(() => applyEdit(base, { kind: 'unknown' }), { code: 'edit' });
  const changed = applyEdit(applyEdit(base, { kind: 'personal', name: 'memory', value: true }), { kind: 'reset' });
  assert.equal(serialize(changed), before);
  assert.equal(serialize(base), before, 'the input is never changed');
  let many = base; for (let i = 0; i < MAX_HANDLES; i++) many = applyEdit(many, { kind: 'handle', handle: 'h' + i, participant: 'p' });
  assert.throws(() => applyEdit(many, { kind: 'handle', handle: 'one-more', participant: 'p' }), { code: 'handle-many' });
  assert.equal(applyEdit(many, { kind: 'handle', handle: 'h0', participant: 'q' }).handleMap.h0, 'q', 'an existing name can still be changed at the cap');
});

test('composerPolicy: standings reach the composer only when the person restricted them', () => {
  assert.equal('standings' in composerPolicy(defaultPolicy()), false);
  const p = applyEdit(defaultPolicy(), { kind: 'standings', value: ['recorded', 'correction'] });
  assert.deepEqual(composerPolicy(p).standings, ['recorded', 'correction']);
  const none = applyEdit(defaultPolicy(), { kind: 'standings', value: [] });
  assert.deepEqual(composerPolicy(none).standings, []);
  assert.match(describePolicy(none).find((l) => l.id === 'standings').text, /No recorded lines/);
  assert.equal(STANDING_CHOICES.length, 10);
  assert.ok(STANDING_CHOICES.some(([id]) => id === 'synthetic-report'));
});

test('the store: save, read back, an unchanged edit writes nothing, failures change nothing', async () => {
  const storage = memStorage(); const writes = []; const raw = storage.setItem; storage.setItem = (k, v) => { writes.push(k); raw(k, v); };
  const store = createReceiverPolicyStore({ storage, locks: fakeLocks() });
  assert.equal(store.read().stored, false);
  const first = await store.update({ kind: 'personal', name: 'memory', value: true });
  assert.equal(first.ok, true); assert.equal(first.changed, true); assert.equal(store.read().policy.personal.memory, true);
  assert.equal(JSON.parse(storage.getItem(KEY)).v, FORMAT);
  const again = await store.update({ kind: 'personal', name: 'memory', value: true });
  assert.equal(again.ok, true); assert.equal(again.changed, false); assert.equal(writes.length, 1, 'no write for an unchanged choice');
  const bad = await store.update({ kind: 'handle', handle: ' ', participant: 'p' });
  assert.equal(bad.ok, false); assert.equal(bad.code, 'handle-blank'); assert.equal(writes.length, 1);
  const noLocks = createReceiverPolicyStore({ storage, locks: null });
  const refused = await noLocks.update({ kind: 'reset' });
  assert.equal(refused.ok, false); assert.equal(refused.code, 'unsupported'); assert.equal(store.read().policy.personal.memory, true);
  storage.setItem = () => { throw new Error('quota'); };
  const failed = await store.update({ kind: 'personal', name: 'preferences', value: true });
  assert.equal(failed.code, 'write-failed'); assert.equal(store.read().policy.personal.preferences, false);
  storage.setItem = () => {};
  const lost = await store.update({ kind: 'personal', name: 'preferences', value: true });
  assert.equal(lost.code, 'unconfirmed');
});

test('a value from a newer version is read as blocked and never rewritten', async () => {
  const storage = memStorage({ [KEY]: JSON.stringify({ v: 2, personal: { memory: true } }) });
  const store = createReceiverPolicyStore({ storage, locks: fakeLocks() });
  assert.equal(store.read().blocked, true);
  const r = await store.update({ kind: 'reset' });
  assert.equal(r.ok, false); assert.equal(r.code, 'newer');
  assert.equal(JSON.parse(storage.getItem(KEY)).v, 2);
});

// ---- shared state: three tabs, interleaved edits, 20 repeats with seeded orders (I1, I2, I3) ----
function tabs(storage, locks, n = 3) { return Array.from({ length: n }, () => createReceiverPolicyStore({ storage, locks })); }

test('three tabs editing at once: no edit is lost, the stored value is never torn (20 repeats)', async () => {
  for (let repeat = 0; repeat < 20; repeat++) {
    const rand = rng(1000 + repeat);
    const storage = memStorage(); const locks = fakeLocks();
    const seen = []; const rawSet = storage.setItem; storage.setItem = (k, v) => { rawSet(k, v); seen.push(storage.getItem(k)); };
    const [a, b, c] = tabs(storage, locks);
    const edits = [
      [a, { kind: 'personal', name: 'memory', value: true }], [b, { kind: 'personal', name: 'preferences', value: true }], [c, { kind: 'personal', name: 'systemPrompt', value: true }],
      [a, { kind: 'legacy', value: 'include' }], [b, { kind: 'standings', value: ['recorded', 'correction'] }],
      ...Array.from({ length: 20 }, (_, i) => [[a, b, c][i % 3], { kind: 'handle', handle: 'h' + i, participant: 'p' + i }]),
    ].sort(() => rand() - 0.5);
    const results = await Promise.all(edits.map(async ([store, edit]) => { for (let i = Math.floor(rand() * 3); i > 0; i--) await tick(); return [edit, await store.update(edit)]; }));
    for (const [, r] of results) assert.equal(r.ok, true, JSON.stringify(r));
    const final = parsePolicy(storage.getItem(KEY)).policy;
    assert.deepEqual(final.personal, { memory: true, preferences: true, systemPrompt: true });
    assert.equal(final.legacyTranscript, 'include'); assert.deepEqual(final.standings, ['recorded', 'correction']);
    assert.equal(Object.keys(final.handleMap).length, 20);
    for (let i = 0; i < 20; i++) assert.equal(final.handleMap['h' + i], 'p' + i);
    for (const [index, text] of seen.entries()) {
      const p = parsePolicy(text);
      assert.equal(p.ok, true);
      assert.equal(p.damaged, undefined);
      assert.equal(JSON.parse(text).v, FORMAT);
      assert.equal(p.revision, index + 1, 'every verified durable edit advances one revision');
    }
  }
});

test('the same field edited from two tabs: the last edit wins and nothing else is lost (20 repeats)', async () => {
  for (let repeat = 0; repeat < 20; repeat++) {
    const rand = rng(5000 + repeat); const storage = memStorage(); const [a, b] = tabs(storage, fakeLocks(), 2);
    const order = [];
    const run = (store, value, label) => (async () => { for (let i = Math.floor(rand() * 4); i > 0; i--) await tick(); const r = await store.update({ kind: 'legacy', value }); order.push([label, value, r.ok]); return r; })();
    await Promise.all([run(a, 'include', 'a'), run(b, 'exclude', 'b'), a.update({ kind: 'personal', name: 'memory', value: true })]);
    const final = parsePolicy(storage.getItem(KEY)).policy;
    assert.equal(final.personal.memory, true, 'the other field survives');
    const lastWriter = order.filter(([, , ok]) => ok).at(-1);
    assert.equal(final.legacyTranscript, lastWriter[1]);
  }
});

test('an abrupt failure of a write leaves the last good value and the next edit works (20 repeats)', async () => {
  for (let repeat = 0; repeat < 20; repeat++) {
    const rand = rng(9000 + repeat); const storage = memStorage(); const store = createReceiverPolicyStore({ storage, locks: fakeLocks() });
    const raw = storage.setItem; let calls = 0; const failAt = 1 + Math.floor(rand() * 5);
    storage.setItem = (k, v) => { calls++; if (calls === failAt) throw new Error('killed mid-write'); raw(k, v); };
    const expected = defaultPolicy(); let kept = serialize(expected);
    for (let i = 0; i < 7; i++) {
      const edit = { kind: 'handle', handle: 'n' + i, participant: 'p' + i };
      const before = storage.getItem(KEY);
      const r = await store.update(edit);
      if (r.ok) { kept = storage.getItem(KEY); assert.equal(parsePolicy(kept).policy.handleMap['n' + i], 'p' + i); }
      else { assert.equal(storage.getItem(KEY), before, 'a failed edit left the value as it was (I3)'); assert.equal(r.code, 'write-failed'); }
      assert.equal(parsePolicy(storage.getItem(KEY)).ok, true);
    }
    const names = Object.keys(parsePolicy(storage.getItem(KEY)).policy.handleMap);
    assert.equal(names.length, 6, 'exactly the one failed edit is missing (I4)');
  }
});

test('NEGATIVE CONTROL: without the lock a competing write between read and write IS lost, so the tests above would notice', async () => {
  let lost = 0;
  for (let repeat = 0; repeat < 20; repeat++) {
    const storage = memStorage(); const noLock = { request: (name, opts, fn) => Promise.resolve().then(() => fn({ name })) };
    const a = createReceiverPolicyStore({ storage, locks: noLock }), b = createReceiverPolicyStore({ storage, locks: noLock });
    // the competing tab writes after tab a has read and before tab a writes
    const raw = storage.setItem; let armed = true;
    storage.setItem = (k, v) => { if (armed) { armed = false; raw(k, serialize(applyEdit(defaultPolicy(), { kind: 'personal', name: 'preferences', value: true }))); } raw(k, v); };
    await a.update({ kind: 'personal', name: 'memory', value: true });
    await b.update({ kind: 'legacy', value: 'include' });
    if (!parsePolicy(storage.getItem(KEY)).policy.personal.preferences) lost++;
  }
  assert.equal(lost, 20, 'every repeat loses the competing write: this harness detects a missing lock');
});

test('summarizeComposition: counts and reasons in plain words, never the text', () => {
  const out = summarizeComposition({ items: [{ kind: 'message', text: 'SECRET' }, { kind: 'message', text: 'SECRET2' }, { kind: 'document' }],
    excluded: [{ id: 'memory', kind: 'memory', reason: 'personal-scope' }, { id: 'm', kind: 'message', reason: 'legacy-excluded' }, { id: 'd', kind: 'document', reason: 'carrier-message-not-permitted' }] }, [{ id: 'big', name: 'big.txt', why: 'too-long' }]);
  assert.deepEqual(out.told.map((t) => t.text), ['2 lines of the conversation', '1 document']);
  assert.ok(out.left.some((l) => /memory left out: you have not shared it/.test(l.text)));
  assert.ok(out.left.some((l) => /document left out: it is too long to hand over whole/.test(l.text)));
  assert.equal(JSON.stringify(out).includes('SECRET'), false);
  assert.equal(summarizeComposition({ error: { message: 'No such receiver.' } }).error, 'No such receiver.');
});

test('documents: the ones the conversation carries, with their carrier message; the rest named as left out', async () => {
  const docs = { d1: { id: 'd1', name: 'notes.txt', text: 'hello' }, big: { id: 'big', name: 'big.txt', text: 'x'.repeat(MAX_DOCUMENT_CHARS + 1) }, ok: { id: 'ok', name: 'edge.txt', text: 'y'.repeat(MAX_DOCUMENT_CHARS) }, nope: { id: 'nope', name: 'x', text: null } };
  const r = createReceiverDocuments({ store: { get: async (id) => { if (id === 'boom') throw new Error('gone'); return docs[id] || null; } } });
  const view = { messages: [
    { id: 'm1', role: 'user', attachments: [{ id: 'd1', name: 'notes.txt', kind: 'text' }, { id: 'img', name: 'p.png', kind: 'image' }, { id: 'big', name: 'big.txt', kind: 'text' }] },
    { id: 'm2', role: 'user', attachments: [{ id: 'd1', name: 'notes.txt', kind: 'text' }, { id: 'ok', name: 'edge.txt', kind: 'text' }, { id: 'missing' }, { id: 'boom' }, { id: 'nope' }] },
    { id: 'm3', role: 'user', excluded: true, attachments: [{ id: 'hidden', name: 'h.txt' }] },
    { id: 'm4', role: 'system', notice: true, attachments: [{ id: 'hidden2', name: 'h.txt' }] }] };
  const { documents, omitted } = await r.gather({ id: 't' }, view);
  assert.deepEqual(documents.map((d) => [d.id, d.attachedTo]), [['d1', 'm1'], ['ok', 'm2']]);
  assert.deepEqual(omitted.map((o) => [o.id, o.why]), [['img', 'not-text'], ['big', 'too-long'], ['missing', 'unavailable'], ['boom', 'unavailable'], ['nope', 'unavailable']]);
  assert.equal(documents.every((d) => d.audience === undefined), true, 'a document has no audience of its own: it follows its carrier message');
  assert.deepEqual((await r.documents({ id: 't' }, view)).map((d) => d.id), ['d1', 'ok']);
});
