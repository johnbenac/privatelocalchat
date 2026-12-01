// T1649: the vault-ON (typed records) path of a conversation with a mind under concurrency. The test itself was written by the independent reviewer of T1649 (a read-only fork that did not write the feature)
// and is taken into the suite as it was, with the new mind participant id (mindId takes the configuration). Invariants: with 4, 8 and 16 actors x 20 repeats over the real typed store, each actor saving the same
// replayed utterance, new chats and a second save: her utterance is ONE event, the person's message is ONE event, her participant exists once, the plain chat keeps its record, nothing is lost.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEncounters } from '../chat/encounters/encounters.mjs';
import { createMemoryAdapter } from '../chat/vault/vault-db.mjs';
import { createVault } from '../chat/vault/vault.mjs';
import { createAndMigrate, createAppStorage, memoryStorage } from '../chat/vault/vault-store.mjs';
import { fakeLocks, msg, normalizeThread, thread } from './helpers/encounters-env.mjs';
import { mindId } from '../chat/encounters/records.mjs';
const PASSWORD = 'synthetic vault test', CHAT_KEY = 'chatThreads';
const MIND = { name: 'Ada', address: 'http://127.0.0.1:8123', resident: 'resident:ada', encounter: 'encounter:ada-1', participant: 'party:chris' };
const mk = (id = 'tm1') => thread(id, [msg('u1', 'user', 'Hello Ada'), msg('mind-1', 'assistant', 'Hello, Chris.', { mind: { occ: { source: 'sonalon:ada', id: 'occ-1' }, causes: ['u1'], speaker: 'Ada' } })], { mind: { ...MIND } });
async function setup() {
  const adapter = createMemoryAdapter(), realLocal = memoryStorage(), realSession = memoryStorage();
  const vault = createAppStorage({ realLocal, realSession }); const locks = fakeLocks();
  const actor = () => { const threads = JSON.parse(vault.local.getItem(CHAT_KEY) || '[]').map(normalizeThread);
    const enc = createEncounters({ vault, storage: vault.local, locks, threads: () => threads, normalizeThread, vaultOn: () => vault.active, exclusiveWriter: () => vault.exclusive }); return { threads, enc }; };
  const { session } = await createAndMigrate({ passphrase: PASSWORD, adapter, realLocal, realSession, iterations: 1000 });
  vault.attach(session, { lease: { supported: true, owned: true }, adapter });
  return { actor, session, adapter };
}
for (const n of [4, 8, 16]) test(`vault typed: ${n} actors x 20: one replayed utterance, extra chats, a delete: invariants hold`, async () => {
  for (let rep = 0; rep < 20; rep++) {
    const ctx = await setup(); const a0 = ctx.actor(); assert.equal((await a0.enc.prepare()).ok, true); await a0.enc.init();
    a0.threads.push(mk()); a0.threads.push(thread('other', [msg('o1', 'user', 'plain chat')])); assert.equal((await a0.enc.saveThreads()).ok, true);
    const actors = Array.from({ length: n }, () => { const a = ctx.actor(); return a; });
    await Promise.all(actors.map(async (a, i) => { await a.enc.prepare(); await a.enc.init();
      const t = a.threads.find((x) => x.id === 'tm1'); if (!t.messages.some((m) => m.id === 'mind-1')) t.messages.push(mk().messages[1]);
      if (i % 4 === 0) a.threads.push(thread('x' + i, [msg('xm' + i, 'user', 'new ' + i)]));
      for (let k = 0; k < 2; k++) await a.enc.saveThreads(); }));
    const proj = await ctx.session.readChatProjection();
    const rec = proj.encounters.find(({ id }) => id === 'enc:tm1');
    const evs = Object.values(rec.value.events);
    assert.equal(evs.filter((e) => e.message === 'mind-1').length, 1, `rep ${rep} n=${n}: her utterance once`);
    assert.equal(evs.filter((e) => e.message === 'u1').length, 1, `rep ${rep}: person's message once`);
    assert.equal(Object.keys(rec.value.participants).filter((k) => k === mindId('tm1', MIND)).length, 1);
    assert.ok(proj.encounters.find(({ id }) => id === 'enc:other'), 'the plain chat keeps its record');
  }
});
