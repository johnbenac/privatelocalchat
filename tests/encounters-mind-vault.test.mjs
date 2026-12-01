// T1649 with the vault ON: a conversation with a mind is recorded in the TYPED encrypted records (the same shapes as the plain ledger), deleting the chat deletes them, a plain ledger written
// before the vault is converted WITH its mind conversation, and an unusable ledger leaves the mind conversation saving without attribution (T1640's rule, unchanged).
// Real modules (chat/encounters, chat/vault) with the in-memory adapter and a fake Web Lock; not a browser. Invariants: V1 her utterance is ONE external event of ONE agent participant under her own
// occurrence after save, lock/unlock and a fresh actor; V2 deleting the chat removes them (owner-scoped); V3 the plain ledger of a mind chat converts exactly once and the plain key goes;
// V4 an unconvertible plain ledger never blocks the chat: both messages are saved, the ledger stays byte-identical.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEncounters, LEDGER_KEY } from '../chat/encounters/encounters.mjs';
import { createMemoryAdapter } from '../chat/vault/vault-db.mjs';
import { createVault } from '../chat/vault/vault.mjs';
import { createAndMigrate, createAppStorage, memoryStorage } from '../chat/vault/vault-store.mjs';
import { fakeLocks, msg, normalizeThread, thread } from './helpers/encounters-env.mjs';
import { mindId, personId } from '../chat/encounters/records.mjs';

const PASSWORD = 'synthetic vault test';
const CHAT_KEY = 'chatThreads';
const MIND = { name: 'Ada', address: 'http://127.0.0.1:8123', resident: 'resident:ada', encounter: 'encounter:ada-1', participant: 'party:chris' };
const mindThread = (id = 'tm1') => thread(id, [msg('u1', 'user', 'Hello Ada'), msg('mind-1', 'assistant', 'Hello, Chris.', { mind: { occ: { source: 'sonalon:ada', id: 'occ-1' }, causes: ['u1'], speaker: 'Ada' } })], { mind: { ...MIND } });
const unlock = (adapter) => createVault({ adapter }).unlock(PASSWORD);

function setup(adapter = createMemoryAdapter()) {
  const realLocal = memoryStorage(), realSession = memoryStorage();
  const vault = createAppStorage({ realLocal, realSession });
  const locks = fakeLocks();
  function actor() {
    const threads = JSON.parse(vault.local.getItem(CHAT_KEY) || '[]').map(normalizeThread);
    const enc = createEncounters({ vault, storage: vault.local, locks, threads: () => threads, normalizeThread, vaultOn: () => vault.active, exclusiveWriter: () => vault.exclusive });
    return { threads, enc };
  }
  async function enable() {
    const { session } = await createAndMigrate({ passphrase: PASSWORD, adapter, realLocal, realSession, iterations: 1000 });
    vault.attach(session, { lease: { supported: true, owned: true }, adapter });
    return session;
  }
  return { actor, vault, realLocal, enable, adapter };
}

test('V1/V2: with the vault on, her utterance is one external event under her own occurrence; deleting the chat removes the records', async () => {
  const ctx = setup(); const session = await ctx.enable();
  const { enc, threads } = ctx.actor();
  assert.equal((await enc.prepare()).ok, true); await enc.init();
  threads.push(mindThread()); const saved = await enc.saveThreads(); assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), null, 'no plain ledger is written while the vault is on');
  const reopened = await unlock(ctx.adapter);
  const projected = await reopened.readChatProjection();
  const rec = projected.encounters.find(({ id }) => id === 'enc:tm1');
  assert.ok(rec, 'the mind chat has its own typed encounter record');
  const events = Object.values(rec.value.events);
  assert.equal(events.length, 2);
  const hers = events.find((e) => e.message === 'mind-1');
  assert.equal(hers.expression, 'external'); assert.equal(hers.speaker, mindId('tm1', MIND)); assert.deepEqual({ s: hers.occ.source, i: hers.occ.id }, { s: 'sonalon:ada', i: 'occ-1' });
  assert.equal(events.find((e) => e.message === 'u1').expression, 'person');
  assert.equal(rec.value.participants[mindId('tm1', MIND)].individualId, 'resident:ada'); assert.equal(rec.value.participants[mindId('tm1', MIND)].standing, 'asserted');
  reopened.lock();
  // a second save of the same chat (a replay) adds nothing
  assert.equal((await enc.saveThreads()).ok, true);
  const again = await unlock(ctx.adapter); const rec2 = (await again.readChatProjection()).encounters.find(({ id }) => id === 'enc:tm1');
  assert.equal(Object.keys(rec2.value.events).length, 2); again.lock();
  // deleting the chat removes its records
  threads.splice(0, 1); assert.equal((await enc.saveThreads()).ok, true);
  assert.equal(session.state.encounters.has('enc:tm1'), false);
  const gone = await unlock(ctx.adapter); assert.equal((await gone.readChatProjection()).encounters.length, 0); gone.lock();
});

test('V3: a plain ledger that holds a mind conversation converts to typed records exactly once', async () => {
  const ctx = setup();
  const { enc, threads } = ctx.actor(); await enc.init();
  threads.push(mindThread()); assert.equal((await enc.saveThreads()).ok, true);
  const plain = ctx.realLocal.getItem(LEDGER_KEY); assert.ok(plain, 'the plain ledger holds the mind conversation');
  const before = JSON.parse(plain); assert.equal(Object.values(before.events).filter((e) => e.thread === 'tm1').length, 2);
  const session = await ctx.enable();
  const next = ctx.actor(); assert.equal((await next.enc.prepare()).ok, true); await next.enc.init();
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), null, 'the plain ledger is gone after conversion');
  const rec = (await session.readChatProjection()).encounters.find(({ id }) => id === 'enc:tm1');
  assert.equal(Object.keys(rec.value.events).length, 2);
  assert.equal((await next.enc.saveThreads()).ok, true);
  const rec2 = (await session.readChatProjection()).encounters.find(({ id }) => id === 'enc:tm1');
  assert.equal(Object.keys(rec2.value.events).length, 2, 'exactly once');
});

test('V4: an unconvertible plain ledger never blocks the mind chat: both messages are saved, the ledger is untouched', async () => {
  const ctx = setup();
  const odd = JSON.stringify({ v: 1, rev: 1, epoch: 0, encounters: {}, participants: {}, events: {}, holders: {}, futureField: { keep: 'me' } });
  ctx.realLocal.setItem(LEDGER_KEY, odd);
  const session = await ctx.enable();
  const { enc, threads } = ctx.actor(); const prepared = await enc.prepare(); await enc.init();
  threads.push(mindThread()); const r = await enc.saveThreads();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(ctx.realLocal.getItem(LEDGER_KEY), odd, 'the plain ledger is byte-identical');
  const chats = (await session.readChatProjection()).threads;
  const saved = chats.find((t) => (t.id ?? t.value?.id) === 'tm1') || chats[0];
  assert.ok(JSON.stringify(saved).includes('Hello, Chris.'), 'her words are in the saved chat');
});
