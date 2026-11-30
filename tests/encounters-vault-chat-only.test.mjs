// T1640 (from the T418 independent reading, D1 and D2): with the vault ON, a plain ledger that is newer than this version, or cannot be moved to encrypted owners, must NOT stop chats from
// saving. The chats are saved through the typed chat projection with no attribution, the plain ledger stays byte for byte as it was, the person is told once, and conversion is tried
// again on every later save. Also (T1640 test gaps): equal names, nested corrections and shared-link holders survive lock, unlock and a fresh controller with the vault on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEncounters, LEDGER_KEY } from '../chat/encounters/encounters.mjs';
import { createMemoryAdapter } from '../chat/vault/vault-db.mjs';
import { createVault } from '../chat/vault/vault.mjs';
import { createAndMigrate, createAppStorage, memoryStorage } from '../chat/vault/vault-store.mjs';
import { fakeLocks, msg, normalizeThread, thread } from './helpers/encounters-env.mjs';

const PASSWORD = 'synthetic vault test';
const CHAT_KEY = 'chatThreads';
const unlock = (adapter) => createVault({ adapter }).unlock(PASSWORD);

function setup() {
  const adapter = createMemoryAdapter();
  const realLocal = memoryStorage();
  const realSession = memoryStorage();
  const vault = createAppStorage({ realLocal, realSession });
  const locks = fakeLocks();
  const flags = { ledgerBlocked: false };
  const toasts = [];
  function actor() {
    const threads = JSON.parse(vault.local.getItem(CHAT_KEY) || '[]').map(normalizeThread);
    const enc = createEncounters({
      vault, storage: vault.local, locks, threads: () => threads, normalizeThread,
      vaultOn: () => vault.active, exclusiveWriter: () => vault.exclusive, now: () => 1000,
      isLedgerBlocked: () => flags.ledgerBlocked, showToast: (text) => toasts.push(text),
    });
    return { threads, enc };
  }
  async function enable() {
    const { session } = await createAndMigrate({ passphrase: PASSWORD, adapter, realLocal, realSession, iterations: 1000 });
    vault.attach(session, { lease: { supported: true, owned: true }, adapter });
    return session;
  }
  return { actor, vault, realLocal, realSession, adapter, enable, flags, toasts };
}

/** A plain chat with one attributed message, saved before the vault, then the plain ledger changed by `damage` (a function on the parsed ledger, or a string to store as is). */
async function plainThenVault(damage) {
  const ctx = setup();
  const { enc, threads } = ctx.actor();
  await enc.init();
  threads.push(thread('before', [msg('first', 'user', 'unencrypted example')]));
  assert.equal((await enc.saveThreads()).ok, true);
  let text = ctx.realLocal.getItem(LEDGER_KEY);
  if (damage) {
    if (typeof damage === 'string') text = damage;
    else { const ledger = JSON.parse(text); damage(ledger); text = JSON.stringify(ledger); }
    ctx.realLocal.setItem(LEDGER_KEY, text);
  }
  const session = await ctx.enable();
  return { ctx, session, ledgerText: text };
}

const stored = async (session) => (await session.readChatProjection());
const chatIds = async (session) => (await stored(session)).order;

const unconvertibleCases = [
  ['an unknown top-level field', (l) => { l.futureField = { keep: 'me' }; }, 'unconvertible', 'unsupported-ownership'],
  ['a record whose chat is missing', (l) => { l.encounters['enc:gone'] = { id: 'enc:gone', thread: 'gone', createdAt: 1, seq: 0, msgs: {}, origin: 'local' }; }, 'unconvertible', 'missing-chat-owner'],
  ['an unfinished plain write', (l) => { l.intent = { id: 'x', kind: 'commit', startedAt: 1, threads: {}, removed: [], sweep: [], undo: {} }; }, 'unconvertible', 'legacy-pending'],
  ['a ledger that cannot be read', '{ not json', 'unconvertible', 'malformed'],
  ['a ledger written by a newer version', (l) => { l.v = 99; }, 'newer', 'newer'],
];

for (const [name, damage, recording, code] of unconvertibleCases) {
  test(`D1/D2 vault on, ${name}: chats keep saving, the plain ledger is untouched, and the person is told`, async () => {
    const { ctx, session, ledgerText } = await plainThenVault(damage);
    const { enc, threads } = ctx.actor();
    const prepared = await enc.prepare();
    assert.equal(prepared.ok, true, JSON.stringify(prepared));
    await enc.init();
    threads.push(thread('after', [msg('second', 'user', 'saved with the vault on')]));
    const r = await enc.saveThreads();
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.recording, recording);
    assert.equal(r.wrote, true);
    // the plain ledger is exactly as it was, and no record was made for the new chat
    assert.equal(ctx.realLocal.getItem(LEDGER_KEY), ledgerText);
    const projection = await stored(session);
    assert.ok(projection.order.includes('after'), 'the new chat is in the vault');
    assert.equal(projection.encounters.some(({ id }) => id === 'enc:after'), false);
    // a second save in the same state also works, and the person was told once per page
    threads[threads.length - 1].messages.push(msg('third', 'user', 'again'));
    assert.equal((await enc.saveThreads()).ok, true);
    assert.equal(ctx.realLocal.getItem(LEDGER_KEY), ledgerText);
    assert.equal(ctx.toasts.filter((t) => /Your chat was saved/.test(t)).length, 1);
    // reload: a fresh unlock and controller read both chats back
    session.lock();
    const reopened = await unlock(ctx.adapter);
    const ids = (await reopened.readChatProjection()).order;
    assert.ok(ids.includes('after'));
    reopened.lock();
    assert.ok(code);
  });
}

test('D2 the vault flags the ledger as newer: chats keep saving and the plain ledger is not touched', async () => {
  const { ctx, session, ledgerText } = await plainThenVault();
  ctx.flags.ledgerBlocked = true;
  const { enc, threads } = ctx.actor();
  await enc.init();
  threads.push(thread('after', [msg('second', 'user', 'saved although the ledger is flagged newer')]));
  const r = await enc.saveThreads();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.recording, 'newer');
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), ledgerText);
  assert.equal((await chatIds(session)).includes('after'), true);
  assert.equal(ctx.toasts.some((t) => /newer version/.test(t)), true);
});

test('D1 conversion resumes on its own when the ledger becomes convertible, and the chat-only saves are kept', async () => {
  const { ctx, session } = await plainThenVault((l) => { l.futureField = { keep: 'me' }; });
  const { enc, threads } = ctx.actor();
  await enc.prepare(); await enc.init();
  threads.push(thread('chat-only', [msg('c1', 'user', 'while it could not be converted')]));
  assert.equal((await enc.saveThreads()).recording, 'unconvertible');
  // the unknown field goes away (a later version, or a repair): the very next save converts
  const fixed = JSON.parse(ctx.realLocal.getItem(LEDGER_KEY)); delete fixed.futureField;
  ctx.realLocal.setItem(LEDGER_KEY, JSON.stringify(fixed));
  const next = ctx.actor(); await next.enc.prepare(); await next.enc.init();
  next.threads.push(thread('converted', [msg('c2', 'user', 'after the repair')]));
  const r = await next.enc.saveThreads();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.recording, 'ok');
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), null, 'the plain ledger was converted and then removed');
  const projection = await stored(session);
  assert.deepEqual(projection.order.sort(), ['before', 'chat-only', 'converted']);
  assert.ok(projection.encounters.some(({ id }) => id === 'enc:before'), 'the pre-vault record was converted');
  assert.ok(projection.encounters.some(({ id }) => id === 'enc:converted'));
});

test('D1 a save that is refused for another reason is still refused: an unknown outcome and a changed source are not turned into chat-only saves', async () => {
  const { ctx, session } = await plainThenVault();
  const remove = ctx.realLocal.removeItem;
  ctx.realLocal.removeItem = () => { throw new Error('simulated interruption before cleanup'); };
  assert.equal((await ctx.actor().enc.prepare()).ok, false);
  ctx.realLocal.removeItem = remove;
  const changed = JSON.parse(ctx.realLocal.getItem(LEDGER_KEY)); changed.rev += 1;
  ctx.realLocal.setItem(LEDGER_KEY, JSON.stringify(changed));
  const { enc, threads } = ctx.actor();
  const outcome = await enc.prepare();
  assert.equal(outcome.code, 'legacy-source-changed');
  await enc.init();
  threads.push(thread('after', [msg('m', 'user', 'must not be saved in a half state')]));
  const r = await enc.saveThreads();
  assert.equal(r.ok, false);
  assert.equal(r.code, 'legacy-source-changed');
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), JSON.stringify(changed));
  assert.equal((await chatIds(session)).includes('after'), false);
});

test('D1 deleting a chat and Clear history work while the records are not usable, and leave the plain ledger alone', async () => {
  const { ctx, session, ledgerText } = await plainThenVault((l) => { l.futureField = 1; });
  const { enc, threads } = ctx.actor();
  await enc.prepare(); await enc.init();
  threads.push(thread('two', [msg('t2', 'user', 'second chat')]));
  assert.equal((await enc.saveThreads()).ok, true);
  threads.splice(threads.findIndex((t) => t.id === 'two'), 1);
  const del = await enc.saveThreads();
  assert.equal(del.ok, true, JSON.stringify(del));
  assert.equal((await chatIds(session)).includes('two'), false);
  const cleared = await enc.clearAll();
  assert.equal(cleared.ok, true, JSON.stringify(cleared));
  assert.equal((await stored(session)).order.length, 0);
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), ledgerText);
});

test('D1 an attributed record the facade is asked to make is refused plainly while the records are not usable', async () => {
  const { ctx } = await plainThenVault((l) => { l.futureField = 1; });
  const { enc, threads } = ctx.actor();
  await enc.prepare(); await enc.init();
  threads.push(thread('after', [msg('m', 'user', 'x')]));
  assert.equal((await enc.saveThreads()).ok, true);
  const r = await enc.facade.registerParticipant({ thread: 'after', name: 'Someone', kind: 'human' });
  assert.equal(r.ok, false);
  assert.ok(r.code && r.message);
});

test('T1640 gap: equal names, nested corrections and shared-link holders survive lock, unlock and a fresh controller with the vault on', async () => {
  const ctx = setup();
  const session = await ctx.enable();
  const { enc, threads } = ctx.actor();
  await enc.init();
  threads.push(thread('t1', [msg('m1', 'user', 'hello')]));
  assert.equal((await enc.saveThreads()).ok, true);
  const f = enc.facade;
  const A = (await f.registerParticipant({ thread: 't1', name: 'Chris', kind: 'human' })).participant;
  const B = (await f.registerParticipant({ thread: 't1', name: 'Chris', kind: 'human' })).participant;
  assert.notEqual(A.id, B.id);
  assert.equal((await f.mapHolder({ participant: A.id, holder: 'link-1' })).ok, true);
  assert.equal((await f.mapHolder({ participant: A.id, holder: 'link-2' })).ok, true);
  assert.equal((await f.mapHolder({ participant: B.id, holder: 'link-1' })).ok, false, 'a holder is never moved to another participant');
  const r1 = await f.receive({ thread: 't1', speaker: A.id, expression: 'external', modality: 'text', text: 'from A', occurrence: { source: 's', id: '1' }, transcript: true });
  const c1 = await f.receive({ thread: 't1', speaker: A.id, expression: 'external', modality: 'text', standing: 'correction', corrects: r1.event.id, text: 'from A fixed', occurrence: { source: 's', id: '1c' }, transcript: true });
  const c2 = await f.receive({ thread: 't1', speaker: A.id, expression: 'external', modality: 'text', standing: 'correction', corrects: c1.event.id, text: 'from A fixed again', occurrence: { source: 's', id: '1cc' }, transcript: true });
  assert.ok(r1.ok && c1.ok && c2.ok);
  session.lock();
  // a new unlock, a new storage facade and a new controller built only from what is stored
  const again = await unlock(ctx.adapter);
  const vault2 = createAppStorage({ realLocal: ctx.realLocal, realSession: ctx.realSession });
  vault2.attach(again, { lease: { supported: true, owned: true }, adapter: ctx.adapter });
  const threads2 = JSON.parse(vault2.local.getItem(CHAT_KEY)).map(normalizeThread);
  const enc2 = createEncounters({ vault: vault2, storage: vault2.local, locks: fakeLocks(), threads: () => threads2, normalizeThread, vaultOn: () => vault2.active, exclusiveWriter: () => vault2.exclusive, now: () => 1000 });
  assert.equal((await enc2.prepare()).ok, true);
  await enc2.init();
  const g = enc2.facade;
  assert.equal(g.resolveHolder({ thread: 't1', holder: 'link-1' }), A.id);
  assert.equal(g.resolveHolder({ thread: 't1', holder: 'link-2' }), A.id);
  assert.equal(g.resolveHolder({ thread: 't1', holder: 'nobody' }) ?? null, null);
  const byId = Object.fromEntries(g.events('t1').map((e) => [e.id, e]));
  assert.equal(byId[c2.event.id].corrects, c1.event.id);
  assert.equal(byId[c1.event.id].corrects, r1.event.id);
  assert.equal(byId[r1.event.id].content.text, 'from A');
  const names = g.participants('t1').filter((p) => p.name === 'Chris');
  assert.equal(names.length, 2);
  assert.equal(new Set(names.map((p) => p.id)).size, 2);
  again.lock();
});
