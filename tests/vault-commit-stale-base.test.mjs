// T1583: a chat save in vault mode must not fail because of an append that is not about chats.
// The vault engine refuses a typed commit whose snapshot is no longer the stored log ('stale-base') and writes nothing. The page appends to the same log at any moment (the composer draft,
// the open chat, a preference), so a send or an answer's save met by one of those was refused ("Your message was not sent") although none of the chats it was made from had changed.
// The commit step in chat/vault/vault-store.mjs now makes the plan again on the fresh base when, and only when, the chat content is exactly what the plan was made from.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEncounters } from '../chat/encounters/encounters.mjs';
import { createMemoryAdapter } from '../chat/vault/vault-db.mjs';
import { createAndMigrate, createAppStorage, memoryStorage } from '../chat/vault/vault-store.mjs';
import { fakeLocks, msg, normalizeThread, thread } from './helpers/encounters-env.mjs';

const PASSWORD = 'synthetic vault test';

async function sealedActor() {
  const adapter = createMemoryAdapter(), realLocal = memoryStorage(), realSession = memoryStorage();
  const vault = createAppStorage({ realLocal, realSession });
  const locks = fakeLocks();
  const threads = [thread('first', [msg('m0', 'user', 'a question before encryption')])];
  const make = (list) => createEncounters({ vault, storage: vault.local, locks, threads: () => list, normalizeThread, vaultOn: () => vault.active, exclusiveWriter: () => vault.exclusive });
  const before = make(threads);
  await before.init();
  assert.equal((await before.saveThreads()).ok, true);
  const { session } = await createAndMigrate({ passphrase: PASSWORD, adapter, realLocal, realSession, iterations: 1000 });
  vault.attach(session, { lease: { supported: true, owned: true }, adapter });
  const list = JSON.parse(vault.local.getItem('chatThreads') || '[]').map(normalizeThread);
  const enc = make(list);
  assert.equal((await enc.prepare()).ok, true);
  await enc.init();
  return { enc, list, session };
}

test('an append that is not about chats between the snapshot and the write does not fail the save', async () => {
  const { enc, list, session } = await sealedActor();
  list.push(thread('later', [msg('m1', 'user', 'a question while sealed')]));
  const real = session.commitChatProjection.bind(session);
  let calls = 0;
  session.commitChatProjection = async (plan, options) => {
    calls += 1;
    if (calls === 1) await session.setKv('l/plc.drafts.v1', JSON.stringify({ later: 'half a sentence' }));   // what the composer's draft save does, between the snapshot and this write
    return real(plan, options);
  };
  const saved = await enc.saveThreads();
  assert.equal(saved.ok, true, 'the save went through: ' + JSON.stringify(saved));
  assert.equal(calls, 2, 'the first write was refused (stale base) and the plan was made again once');
  const stored = await session.readChatProjection();
  const later = stored.threads.find((t) => t.id === 'later');
  assert.ok(later, 'the chat is stored');
  assert.equal(later.messages.length, 1, 'with its message');
});

test('a refused save keeps its refusal when the chats themselves changed meanwhile', async () => {
  const { enc, list, session } = await sealedActor();
  list.push(thread('later', [msg('m1', 'user', 'a question while sealed')]));
  const real = session.commitChatProjection.bind(session);
  let calls = 0;
  session.commitChatProjection = async (plan, options) => {
    calls += 1;
    if (calls === 1) {
      // another writer commits a change to a chat after this save's snapshot was read
      const fresh = await session.readChatProjection();
      const changed = { ...fresh.threads[0], title: 'changed elsewhere' };
      const other = await real({ base: fresh.base, operationId: 'other-writer-1', logical: fresh.index.logical, threads: { put: [changed], create: [], remove: [], order: fresh.order }, encounters: { put: [], remove: [] }, standalone: { create: [], destroy: [] } }, options);
      assert.equal(other.status, 'committed', 'the other writer committed: ' + JSON.stringify(other));
    }
    return real(plan, options);
  };
  const saved = await enc.saveThreads();
  assert.equal(saved.ok, false, 'the save is refused, not repeated over a change it did not see');
  assert.equal(calls, 1, 'no second write was attempted');
  const stored = await session.readChatProjection();
  assert.equal(stored.threads.find((t) => t.id === 'later'), undefined, 'the refused chat was not stored');
  assert.equal(stored.threads.find((t) => t.title === 'changed elsewhere') !== undefined, true, 'the other change is intact');
});

test('a refusal for any other reason is not repeated', async () => {
  const { enc, list, session } = await sealedActor();
  list.push(thread('later', [msg('m1', 'user', 'a question while sealed')]));
  let calls = 0;
  session.commitChatProjection = async () => { calls += 1; return { status: 'not-written', id: 'refused-1', operationId: null, reason: 'authority' }; };
  const saved = await enc.saveThreads();
  assert.equal(saved.ok, false, 'the save is refused');
  assert.equal(calls, 1, 'and no second write was attempted');
});

test('an append that keeps coming does not make a save wait for ever', async () => {
  const { enc, list, session } = await sealedActor();
  list.push(thread('later', [msg('m1', 'user', 'a question while sealed')]));
  const real = session.commitChatProjection.bind(session);
  let calls = 0;
  session.commitChatProjection = async (plan, options) => { calls += 1; await session.setKv('l/plc.drafts.v1', JSON.stringify({ n: calls })); return real(plan, options); };   // every write is overtaken
  const saved = await enc.saveThreads();
  assert.equal(saved.ok, false, 'the save is refused after a few tries, not repeated without end');
  assert.ok(calls >= 2 && calls <= 4, 'at most one first write and three more: ' + calls);
});
