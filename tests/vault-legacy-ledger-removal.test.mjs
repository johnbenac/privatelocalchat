// Unverified legacy ledgers can be the sole copy of attributed events. Only
// the typed encounter writer can remove a ledger after converting it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryStorage, createAndMigrate, removeVerifiedPlaintext } from '../chat/vault/vault-store.mjs';
import { createMemoryAdapter } from '../chat/vault/vault-db.mjs';

const MARK = 'LEDGER-MARKER-31', LEDGER = JSON.stringify({ v: 1, rev: 2, epoch: 0, encounters: { 'enc:t0': { text: MARK } } });
const threads = JSON.stringify([{ id: 't0', title: 'one', messages: [{ role: 'user', content: MARK }] }]);
async function enabled(extra = {}) {
  const realLocal = memoryStorage({ chatThreads: threads, 'plc.encounters.v1': LEDGER, ...extra }), realSession = memoryStorage(), adapter = createMemoryAdapter();
  const { session } = await createAndMigrate({ passphrase: 'pw', adapter, realLocal, realSession, iterations: 1000 });
  return { realLocal, realSession, adapter, session };
}
const remove = (c, more = {}) => removeVerifiedPlaintext({ session: c.session, adapter: c.adapter, realLocal: c.realLocal, realSession: c.realSession, exclusive: true, ...more });

test('generic plaintext cleanup preserves an unconverted ledger even with verified chats', async () => {
  const c = await enabled();
  assert.equal(c.realLocal.getItem('plc.encounters.v1'), LEDGER, 'held, not touched by enabling');
  const out = await remove(c);
  assert.ok(out.removed.includes('chatThreads') && out.kept.some(({ key }) => key === 'plc.encounters.v1'), JSON.stringify(out));
  assert.equal(c.realLocal.getItem('plc.encounters.v1'), LEDGER);
});

test('the ledger is kept when the chats were not verified and so not removed', async () => {
  const c = await enabled();
  c.realLocal.setItem('chatThreads', JSON.stringify([{ id: 't0', title: 'edited since', messages: [] }]));   // differs from the vault: kept, not removed
  const out = await remove(c);
  assert.ok(out.kept.some((k) => k.key === 'chatThreads'), JSON.stringify(out));
  assert.equal(c.realLocal.getItem('plc.encounters.v1'), LEDGER, 'the ledger stays while the chats stay');
});

test('a session change during removal stops it before the ledger is touched', async () => {
  const c = await enabled(); let asked = 0;
  await assert.rejects(() => remove(c, { fence: () => ++asked < 3 }), (e) => e.code === 'session-changed');
  assert.equal(c.realLocal.getItem('plc.encounters.v1'), LEDGER);
});

test('with no ledger present nothing else changes', async () => {
  const realLocal = memoryStorage({ chatThreads: threads }), realSession = memoryStorage(), adapter = createMemoryAdapter();
  const { session } = await createAndMigrate({ passphrase: 'pw', adapter, realLocal, realSession, iterations: 1000 });
  const out = await removeVerifiedPlaintext({ session, adapter, realLocal, realSession, exclusive: true });
  assert.deepEqual(out.removed.filter((k) => k !== 'plc.lock.v1'), ['chatThreads']);
});
