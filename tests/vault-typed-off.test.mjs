// T542: turning the vault OFF while typed encounter records exist writes them back into the plain ledger (plc.encounters.v1) in one verified step.
// Runs the app's real chat/vault and chat/encounters modules with typed data (the older transition tests use a synthetic ledger string and never create typed data).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEncounters, LEDGER_KEY } from '../chat/encounters/encounters.mjs';
import { parseLedger } from '../chat/encounters/records.mjs';
import { createMemoryAdapter } from '../chat/vault/vault-db.mjs';
import { VaultError } from '../chat/vault/vault.mjs';
import { createAndMigrate, createAppStorage, memoryStorage, VAULT_MARKER } from '../chat/vault/vault-store.mjs';
import { createVaultControl } from '../chat/vault/vault-control.mjs';
import { providedLease } from './helpers/web-locks-fake.mjs';
import { fakeLocks, msg, normalizeThread, thread } from './helpers/encounters-env.mjs';

const PASSWORD = 'synthetic vault test';
const CHAT_KEY = 'chatThreads';
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));

function setup() {
  const base = createMemoryAdapter();
  const ctrl = { allowReplaces: null, dropLedgerWrites: false, throwLedgerWrites: false };
  // an adapter that can start refusing every typed write (a crash between the phases), and a raw storage that can silently lose the plain ledger write
  const adapter = { ...base, async replaceLog(args) { if (ctrl.allowReplaces !== null && args.expected) { if (ctrl.allowReplaces <= 0) throw new Error('storage refused'); ctrl.allowReplaces -= 1; } return base.replaceLog(args); } };
  const plain = memoryStorage();
  const realLocal = Object.assign(Object.create(Object.getPrototypeOf(plain)), plain, { setItem: (k, v) => { if (ctrl.throwLedgerWrites && k === LEDGER_KEY) throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' }); if (ctrl.dropLedgerWrites && k === LEDGER_KEY) return; plain.setItem(k, v); }, getItem: (k) => plain.getItem(k), removeItem: (k) => plain.removeItem(k), key: (i) => plain.key(i), get length() { return plain.length; } });
  const realSession = memoryStorage();
  const vault = createAppStorage({ realLocal, realSession });
  const locks = fakeLocks();
  const counts = [];
  let blocked = false;
  const actor = () => {
    const threads = JSON.parse(vault.local.getItem(CHAT_KEY) || '[]').map(normalizeThread);
    const enc = createEncounters({
      vault, storage: vault.local, locks, threads: () => threads, normalizeThread,
      vaultOn: () => vault.active, exclusiveWriter: () => vault.exclusive, isLedgerBlocked: () => blocked, onTypedOff: (c) => counts.push(c),
    });
    return { threads, enc };
  };
  async function enable() {
    const { session } = await createAndMigrate({ passphrase: PASSWORD, adapter, realLocal, realSession, iterations: 1000 });
    const lease = providedLease();
    vault.attach(session, { writer: true, lease, adapter });
    return { session, lease };
  }
  const controlFor = (enc, extra = {}) => createVaultControl({
    app: vault, adapter, realLocal, realSession, docs: extra.docs || { all: async () => [], put: async () => {} }, dropDocsDb: async () => {}, reload: () => {},
    iterations: 1000, withTypedChatsOff: enc.withTypedRecordsOff, ...(extra.control || {}),
  });
  return { adapter, ctrl, realLocal, realSession, vault, actor, enable, controlFor, counts, block: (v) => { blocked = v; } };
}

/** Plain chats + records, then the vault on, then more chats in vault mode, one of them deleted while sealed. Returns the sealed ledger. */
async function sealedWithData(ctx) {
  let { enc, threads } = ctx.actor();
  await enc.init();
  threads.push(thread('before', [msg('b1', 'user', 'plain example one')]), thread('gone', [msg('g1', 'user', 'only while sealed')]));
  assert.equal((await enc.saveThreads()).ok, true);
  const { encounter } = await enc.facade.openEncounter({ id: 'standalone' });
  assert.equal((await enc.facade.registerParticipant({ encounter, id: 'p:alone', name: 'Example', kind: 'agent' })).ok, true);
  const { lease } = await ctx.enable();
  ctx.realLocal.removeItem(CHAT_KEY); // the person's "remove the unencrypted copy" after turning encryption on (createAndMigrate leaves it)
  ({ enc, threads } = ctx.actor());
  assert.equal((await enc.prepare()).ok, true);
  await enc.init();
  threads.push(thread('after', [msg('a1', 'assistant', 'sealed example')]));
  assert.equal((await enc.saveThreads()).ok, true);
  threads.splice(threads.findIndex((t) => t.id === 'gone'), 1);
  assert.equal((await enc.saveThreads()).ok, true);
  const session = ctx.vault.vaultSession;
  assert.ok(session.typedHold, 'the vault holds typed records');
  const sealed = await session.readChatProjection();
  return { enc, threads, lease, session, sealedIds: sealed.order.slice(), ledger: JSON.parse(JSON.stringify(enc.store ? enc.store.read().ledger : {})) };
}
const sealedLedger = (ctx) => ctx.actor().enc.facade; // facade.summary() is the cheap comparison

test('turning off converts the typed records into the plain ledger: text, attribution and counters intact, chats deleted while sealed absent', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  const beforeSummary = sealed.enc.facade.summary();
  const control = ctx.controlFor(sealed.enc);
  await control.disable(PASSWORD);

  assert.equal(ctx.vault.active, false, 'the vault is off');
  assert.equal(ctx.realLocal.getItem(VAULT_MARKER), null, 'the marker is gone');
  const raw = ctx.realLocal.getItem(LEDGER_KEY);
  assert.ok(raw, 'the plain ledger was written');
  const parsed = parseLedger(raw);
  assert.equal(parsed.ok, true);
  const plainThreads = JSON.parse(ctx.realLocal.getItem(CHAT_KEY));
  assert.deepEqual(plainThreads.map((t) => t.id).sort(), ['after', 'before']);
  // the records of the two surviving chats and the standalone encounter are there, the deleted chat's are not
  const ids = Object.keys(parsed.ledger.encounters).sort();
  assert.deepEqual(ids, ['enc:after', 'enc:before', 'enc:ext:standalone']);
  assert.equal(Object.values(parsed.ledger.events).some((e) => e.encounter === 'enc:gone'), false);
  assert.equal(JSON.stringify(parsed.ledger).includes('only while sealed'), false, 'nothing of the deleted chat is written back');
  assert.equal(Object.values(parsed.ledger.events).some((e) => e.thread === 'after'), true);
  const { enc } = ctx.actor();
  await enc.init(ctx.realLocal.getItem(CHAT_KEY));
  assert.deepEqual(enc.facade.summary().encounters, beforeSummary.encounters);
  assert.equal(enc.facade.project('after').a1.expression, 'model', 'attribution survives');
  assert.deepEqual(ctx.counts, [{ encounters: 3, participants: Object.keys(parsed.ledger.participants).length, events: Object.keys(parsed.ledger.events).length }], 'counts only, nothing else is reported');
  assert.equal(JSON.stringify(ctx.counts).includes('example'), false);
});

test('plain saving works right after turning off: the coordination record is not stale', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  await ctx.controlFor(sealed.enc).disable(PASSWORD);
  const { enc, threads } = ctx.actor();
  await enc.init(ctx.realLocal.getItem(CHAT_KEY));
  threads.push(thread('later', [msg('l1', 'user', 'saved plain after turning off')]));
  const saved = await enc.saveThreads();
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const ledger = parseLedger(ctx.realLocal.getItem(LEDGER_KEY)).ledger;
  assert.ok(ledger.encounters['enc:later']);
  assert.ok(JSON.parse(ctx.realLocal.getItem(CHAT_KEY)).some((t) => t.id === 'later'));
});

/** Everything the typed records hold, merged back into the ledger's shape (encounters, participants, events), for comparing with a plain ledger. */
async function typedAsLedger(session) {
  const out = { encounters: {}, participants: {}, events: {} };
  for (const { value } of (await session.readChatProjection()).encounters) {
    out.encounters[value.encounter.id] = value.encounter;
    Object.assign(out.participants, value.participants); Object.assign(out.events, value.events);
  }
  return out;
}

test('turning on again after turning off converts the plain ledger back, exactly once and without loss', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  await ctx.controlFor(sealed.enc).disable(PASSWORD);
  const plainBefore = parseLedger(ctx.realLocal.getItem(LEDGER_KEY)).ledger;
  const { session } = await ctx.enable();
  ctx.realLocal.removeItem(CHAT_KEY);
  const { enc } = ctx.actor();
  assert.equal((await enc.prepare()).ok, true);
  await enc.init();
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), null, 'the plain copy is removed after the verified conversion');
  const typed = await typedAsLedger(ctx.vault.vaultSession);
  assert.equal(canon(typed.encounters), canon(plainBefore.encounters));
  assert.equal(canon(typed.participants), canon(plainBefore.participants));
  assert.equal(canon(typed.events), canon(plainBefore.events));
  // and off again: the same records come back
  await ctx.controlFor(enc).disable(PASSWORD);
  const plainAgain = parseLedger(ctx.realLocal.getItem(LEDGER_KEY)).ledger;
  assert.equal(canon(plainAgain.encounters), canon(plainBefore.encounters));
  assert.equal(canon(plainAgain.events), canon(plainBefore.events));
  assert.equal(session !== null, true);
});

async function refusalLeavesEverything(ctx, sealed, run, expectCode) {
  const before = { raw: JSON.stringify(ctx.adapter.raw()), marker: ctx.realLocal.getItem(VAULT_MARKER), ledger: ctx.realLocal.getItem(LEDGER_KEY), threads: ctx.realLocal.getItem(CHAT_KEY) };
  let error = null;
  try { await run(); } catch (e) { error = e; }
  assert.ok(error, 'turning off must refuse');
  if (expectCode) assert.equal(error.code, expectCode, error.message + ' / ' + error.code);
  assert.equal(ctx.vault.active, true, 'the vault is still on');
  assert.equal(ctx.vault.vaultSession, sealed.session, 'the same session is attached');
  assert.equal(ctx.vault.lease, sealed.lease);
  assert.equal(ctx.realLocal.getItem(VAULT_MARKER), before.marker, 'marker unchanged');
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), before.ledger, 'no plain ledger appears (or the one that was there is untouched)');
  assert.equal(ctx.realLocal.getItem(CHAT_KEY), before.threads, 'no plain chats appear');
  assert.equal(JSON.stringify(ctx.adapter.raw()), before.raw, 'the encrypted copy is byte-identical');
  assert.ok(ctx.vault.vaultSession.typedHold, 'the typed records are all still there');
  assert.equal(ctx.vault.typedOffReady, false, 'no conversion proof is left behind');
  return error;
}

test('refuses, changing nothing, when a newer version wrote the records', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  ctx.block(true);
  const error = await refusalLeavesEverything(ctx, sealed, () => ctx.controlFor(sealed.enc).disable(PASSWORD), 'newer');
  assert.match(error.message, /newer version/);
  assert.match(error.message, /Encryption was not turned off/);
});

test('refuses, changing nothing, when an unencrypted ledger already exists and differs (it is never replaced)', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  const stray = JSON.stringify({ v: 1, rev: 99, epoch: 0, encounters: {}, participants: {}, events: {}, holders: {} });
  ctx.realLocal.setItem(LEDGER_KEY, stray);
  await refusalLeavesEverything(ctx, sealed, () => ctx.controlFor(sealed.enc).disable(PASSWORD), null);
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), stray, 'the existing ledger is exactly as it was');
  // even the explicit replace choice for differing items does not replace this ledger
  await refusalLeavesEverything(ctx, sealed, () => ctx.controlFor(sealed.enc).disable(PASSWORD, { replaceDiffering: true }), null);
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), stray);
});

test('refuses, changing nothing, when the typed index cannot be read', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  sealed.session.readChatProjection = async () => { throw new VaultError('typed-unreadable', 'The typed index could not be read.'); };
  await refusalLeavesEverything(ctx, sealed, () => ctx.controlFor(sealed.enc).disable(PASSWORD), 'typed-unreadable');
});

test('refuses, changing nothing, without the typed hook (the old refusal stands)', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  await refusalLeavesEverything(ctx, sealed, () => ctx.controlFor(sealed.enc, { control: { withTypedChatsOff: undefined } }).disable(PASSWORD), 'typed-hold');
});

test('refuses, changing nothing, when this page no longer holds the writer lease', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  await sealed.lease.release();
  const before = ctx.realLocal.getItem(LEDGER_KEY), marker = ctx.realLocal.getItem(VAULT_MARKER);
  await assert.rejects(() => ctx.controlFor(sealed.enc).disable(PASSWORD), (e) => ['no-exclusive', 'session-changed', 'read-only'].includes(e.code));
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), before);
  assert.equal(ctx.realLocal.getItem(VAULT_MARKER), marker);
});

test('the plain ledger is taken out again when removing the vault fails after the conversion and the vault comes back', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  const failing = { ...ctx.adapter, clear: async () => { throw new Error('storage refused'); } };
  let error = null;
  try { await ctx.controlFor(sealed.enc, { control: { adapter: failing } }).disable(PASSWORD); } catch (e) { error = e; }
  assert.ok(error && /storage refused/.test(error.message), 'the failure is reported');
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), null, 'the plain ledger written for the conversion is gone again: the typed records stay the only copy');
  assert.equal(ctx.vault.active, true, 'the same vault is attached again');
  assert.equal(ctx.vault.vaultSession, sealed.session);
  assert.equal(ctx.vault.typedOffReady, false);
  assert.ok(ctx.vault.vaultSession.typedHold);
});

test('the plain ledger is taken out again when turning off fails after the conversion (a differing unencrypted chat list)', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  ctx.realLocal.setItem(CHAT_KEY, JSON.stringify([{ id: 'stray', title: 'differs', messages: [] }]));
  const error = await refusalLeavesEverything(ctx, sealed, () => ctx.controlFor(sealed.enc).disable(PASSWORD), 'conflict');
  assert.deepEqual(error.keys, ['chatThreads']);
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), null, 'rolled back');
  // the typed records are still the only copy and still work: a save in vault mode goes through
  const { enc, threads } = ctx.actor();
  await enc.init();
  threads.push(thread('afterfail', [msg('f1', 'user', 'still sealed')]));
  assert.equal((await enc.saveThreads()).ok, true);
});

test('a typed save started during the conversion cannot slip in between the ledger and the chats', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  const racer = ctx.actor();
  await racer.enc.init();
  racer.threads.push(thread('race', [msg('r1', 'user', 'saved while turning off')]));
  const off = ctx.controlFor(sealed.enc).disable(PASSWORD);
  const saved = racer.enc.saveThreads();
  const [offResult, savedResult] = await Promise.allSettled([off, saved]);
  const plain = ctx.realLocal.getItem(LEDGER_KEY);
  if (offResult.status === 'fulfilled') {
    const ledger = parseLedger(plain).ledger;
    const chats = JSON.parse(ctx.realLocal.getItem(CHAT_KEY)).map((t) => t.id);
    // whichever won, the plain ledger and the plain chats agree: a chat that is there has its record, one that is not has none
    for (const id of chats) assert.ok(ledger.encounters['enc:' + id], id + ' has its record');
    for (const e of Object.values(ledger.encounters)) if (e.thread) assert.ok(chats.includes(e.thread), e.thread + ' is a chat that exists');
  } else {
    assert.equal(ctx.vault.active, true);
    assert.equal(plain, null);
  }
  assert.ok(savedResult.status === 'fulfilled' || savedResult.status === 'rejected');
});

test('refuses, changing nothing, when the plain ledger does not read back after writing it', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  ctx.ctrl.dropLedgerWrites = true;
  const error = await refusalLeavesEverything(ctx, sealed, () => ctx.controlFor(sealed.enc).disable(PASSWORD), 'write-failed');
  assert.match(error.message, /could not be confirmed|could not be written/);
});

test('refuses, changing nothing, while a typed operation is pending and cannot be settled', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  ctx.ctrl.allowReplaces = 1; // phase one (the durable pending marker) lands, phase two and every later write is refused
  sealed.threads.push(thread('unsettled', [msg('u1', 'user', 'crash between the phases')]));
  const result = await sealed.enc.saveThreads();
  assert.equal(result.ok, false, 'the save did not complete');
  assert.equal(JSON.parse(sealed.session.state.kv.get('meta/encounters.index.v1')).pending !== null, true, 'a durable pending marker is there');
  const error = await refusalLeavesEverything(ctx, sealed, () => ctx.controlFor(sealed.enc).disable(PASSWORD), null);
  assert.match(error.message, /Encryption was not turned off|could not be confirmed|settled/i);
});

// ---- the vault-side primitive itself (chat/vault/vault-store.mjs convertLedgerForOff), called directly: the normal flow refuses earlier, so these guard the primitive's own checks ----

const withScope = (ctx, run) => ctx.vault.withChatProjection(run, { allowDisable: true });

test('convertLedgerForOff refuses a differing raw ledger, a blocked key and a write that does not read back, and writes nothing then', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  ctx.realLocal.removeItem(LEDGER_KEY);
  const text = '{"v":1,"rev":5,"epoch":0,"encounters":{},"participants":{},"events":{},"holders":{}}';
  // differing raw ledger
  ctx.realLocal.setItem(LEDGER_KEY, 'something else');
  await assert.rejects(() => withScope(ctx, (scope) => scope.convertLedgerForOff(text)), (e) => e.code === 'legacy-source-changed');
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), 'something else');
  assert.equal(ctx.vault.typedOffReady, false);
  ctx.realLocal.removeItem(LEDGER_KEY);
  // a write that does not read back
  ctx.ctrl.dropLedgerWrites = true;
  await assert.rejects(() => withScope(ctx, (scope) => scope.convertLedgerForOff(text)), (e) => e.code === 'write-failed');
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), null);
  assert.equal(ctx.vault.typedOffReady, false);
  ctx.ctrl.dropLedgerWrites = false;
  // blocked by a newer version
  ctx.vault.setBlocked([LEDGER_KEY]);
  await assert.rejects(() => withScope(ctx, (scope) => scope.convertLedgerForOff(text)), (e) => e.code === 'newer');
  ctx.vault.setBlocked([]);
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), null);
  assert.equal(sealed.session.typedHold !== null, true);
});

test('the conversion proof holds only for exactly the state it was made for', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  ctx.realLocal.removeItem(LEDGER_KEY);
  const text = '{"v":1,"rev":5,"epoch":0,"encounters":{},"participants":{},"events":{},"holders":{}}';
  await withScope(ctx, (scope) => scope.convertLedgerForOff(text));
  assert.equal(ctx.vault.typedOffReady, true);
  assert.doesNotThrow(() => ctx.vault.snapshot(), 'the snapshot is allowed for the converted state');
  const index = sealed.session.state.kv.get('meta/encounters.index.v1');
  sealed.session.state.kv.set('meta/encounters.index.v1', index + ' ');
  assert.equal(ctx.vault.typedOffReady, false, 'a changed typed index voids it');
  assert.throws(() => ctx.vault.snapshot(), (e) => e.code === 'typed-hold');
  sealed.session.state.kv.set('meta/encounters.index.v1', index);
  assert.equal(ctx.vault.typedOffReady, true);
  ctx.realLocal.setItem(LEDGER_KEY, text + ' ');
  assert.equal(ctx.vault.typedOffReady, false, 'a changed plain text voids it');
  ctx.realLocal.setItem(LEDGER_KEY, text);
  assert.equal(ctx.vault.undoLedgerForOff, undefined);
  await withScope(ctx, (scope) => scope.undoLedgerForOff(text));
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), null);
  assert.equal(ctx.vault.typedOffReady, false);
});

// ---- review fixes (T542): the plain ledger is the only copy once the vault is cleared ----

test('B1: when turning off fails AFTER the vault was cleared, the plain ledger is kept and every record is readable', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  const before = sealed.enc.facade.summary();
  const clearedThenFail = { ...ctx.adapter, clear: async (options) => { await ctx.adapter.clear(options); throw new Error('lifecycle moved after the clear'); } };
  let error = null;
  try { await ctx.controlFor(sealed.enc, { control: { adapter: clearedThenFail } }).disable(PASSWORD); } catch (e) { error = e; }
  assert.ok(error && /lifecycle moved after the clear/.test(error.message), 'the failure is reported');
  assert.equal(await ctx.adapter.readHeader(), null, 'the vault really is gone');
  const raw = ctx.realLocal.getItem(LEDGER_KEY);
  assert.ok(raw, 'the plain ledger is still there: it is the only copy');
  assert.equal(parseLedger(raw).ok, true);
  const { enc } = ctx.actor();
  await enc.init(ctx.realLocal.getItem(CHAT_KEY));
  assert.deepEqual(enc.facade.summary().encounters, before.encounters, 'every encounter record is readable from the plain ledger');
  assert.equal(enc.facade.project('after').a1.expression, 'model');
});

test('undo removes only the exact text it wrote: a ledger someone else wrote meanwhile stays', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  let trapped = false;
  const trap = { ...ctx.adapter, readHeader: async () => { if (!trapped && ctx.vault.typedOffReady) { trapped = true; ctx.realLocal.setItem(LEDGER_KEY, 'written by something else'); } return ctx.adapter.readHeader(); } };
  let error = null;
  try { await ctx.controlFor(sealed.enc, { control: { adapter: trap } }).disable(PASSWORD); } catch (e) { error = e; }
  assert.ok(trapped, 'the trap fired after the conversion');
  assert.ok(error, 'turning off stopped (the proof is void once the plain text changed)');
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), 'written by something else', 'what another writer put there is not removed');
  assert.equal(ctx.vault.active, true);
});

test('a write that throws is reported as a failed write, not as the typed hold', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  ctx.ctrl.throwLedgerWrites = true;
  const error = await refusalLeavesEverything(ctx, sealed, () => ctx.controlFor(sealed.enc).disable(PASSWORD), 'write-failed');
  assert.match(error.message, /could not be written back/);
  assert.doesNotMatch(error.message, /stays on/);
});

test('records that cannot be written as a valid plain ledger refuse with a plain-words message', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  const original = sealed.session.readChatProjection.bind(sealed.session);
  sealed.session.readChatProjection = async (options) => { const p = await original(options); return { ...p, index: { ...p.index, logical: { ...p.index.logical, v: 99 } } }; };
  const error = await refusalLeavesEverything(ctx, sealed, () => ctx.controlFor(sealed.enc).disable(PASSWORD), 'invalid-plan');
  assert.match(error.message, /could not be prepared for writing back, so encryption was not turned off and nothing was changed/);
});

test('a differing unencrypted ledger is refused in words that fit turning off, not turning on', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  ctx.realLocal.setItem(LEDGER_KEY, JSON.stringify({ v: 1, rev: 99, epoch: 0, encounters: {}, participants: {}, events: {}, holders: {} }));
  const error = await refusalLeavesEverything(ctx, sealed, () => ctx.controlFor(sealed.enc).disable(PASSWORD), 'legacy-source-changed');
  assert.match(error.message, /already exist here and differ from the encrypted ones/);
  assert.doesNotMatch(error.message, /during conversion/);
});

test('when it cannot be told whether the vault still exists the plain ledger is kept, and the next typed access removes the equal copy', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  const before = sealed.enc.facade.summary();
  const blind = { ...ctx.adapter, readHeader: async () => { if (ctx.vault.typedOffReady) throw new Error('storage unavailable'); return ctx.adapter.readHeader(); } };
  let error = null;
  try { await ctx.controlFor(sealed.enc, { control: { adapter: blind } }).disable(PASSWORD); } catch (e) { error = e; }
  assert.ok(error, 'turning off failed');
  const raw = ctx.realLocal.getItem(LEDGER_KEY);
  assert.ok(raw && parseLedger(raw).ok, 'both copies exist: the plain ledger was not taken out because the vault could not be confirmed');
  assert.ok(ctx.vault.vaultSession.typedHold, 'and the typed records are still there');
  // the vault is still on here: the next typed access finds the equal plain ledger and removes it, leaving the typed records as they were
  assert.equal((await sealed.enc.prepare()).ok, true);
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), null, 'the equal plaintext ledger is removed');
  assert.deepEqual(sealed.enc.facade.summary().encounters, before.encounters);
});

test('nothing of the plain ledger text is kept in the vault store after turning off succeeds', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  await ctx.controlFor(sealed.enc).disable(PASSWORD);
  assert.equal(ctx.vault.typedOffReady, false);
  assert.equal(ctx.vault.active, false);
});

test('the hook keeps the plain ledger when the existence check fails or says no, and removes it only when it says yes', async () => {
  const ctx = setup();
  const sealed = await sealedWithData(ctx);
  const boom = async () => { throw new Error('the rest of turning off failed'); };
  // the check itself throws: unknown, so keep
  await assert.rejects(() => sealed.enc.withTypedRecordsOff(async () => { assert.ok(ctx.realLocal.getItem(LEDGER_KEY), 'the plain ledger exists while the rest runs'); await boom(); }, { vaultStillExists: async () => { throw new Error('cannot tell'); } }), /rest of turning off failed/);
  assert.ok(ctx.realLocal.getItem(LEDGER_KEY), 'unknown: kept');
  ctx.realLocal.removeItem(LEDGER_KEY);
  // the check says no: kept
  await assert.rejects(() => sealed.enc.withTypedRecordsOff(boom, { vaultStillExists: async () => false }), /rest of turning off failed/);
  assert.ok(ctx.realLocal.getItem(LEDGER_KEY), 'the vault is gone: kept');
  ctx.realLocal.removeItem(LEDGER_KEY);
  // no check given at all: kept (the safe default)
  await assert.rejects(() => sealed.enc.withTypedRecordsOff(boom), /rest of turning off failed/);
  assert.ok(ctx.realLocal.getItem(LEDGER_KEY), 'no check: kept');
  ctx.realLocal.removeItem(LEDGER_KEY);
  // the check says yes: taken out again
  await assert.rejects(() => sealed.enc.withTypedRecordsOff(boom, { vaultStillExists: async () => true }), /rest of turning off failed/);
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), null, 'the vault exists: taken out again');
});
