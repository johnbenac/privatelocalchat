// T1075 (offer and recovery code withdrawn 2026-12-06): a test profile made by a dev build may hold a header wrap of type "recovery". Current builds do not know it; they must
// still open the vault with the passphrase and must never drop the wrap when the header is rewritten (docs/DATA-COMPATIBILITY.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createVault, toB64 } from '../chat/vault/vault.mjs';
import { createMemoryAdapter } from '../chat/vault/vault-db.mjs';

const FAST = 1000;
const legacyWrap = { id: 'rc-legacy1', type: 'recovery', createdAt: 1, iv: toB64(new Uint8Array(12)), ct: toB64(new Uint8Array(48)) };

async function legacyVault() {
  const adapter = createMemoryAdapter(), vault = createVault({ adapter });
  const s = await vault.create('first passphrase', { iterations: FAST });
  await s.setKv('k', 'secret chat');
  s.lock();
  const header = await adapter.readHeader();
  await adapter.writeHeader({ ...header, wraps: [...header.wraps, legacyWrap] });
  return adapter;
}
const recoveryWraps = async (adapter) => (await adapter.readHeader()).wraps.filter((w) => w.type === 'recovery');

test('a vault header with a recovery wrap opens with its passphrase and the wrap is left alone', async () => {
  const adapter = await legacyVault();
  const s = await createVault({ adapter }).unlock('first passphrase');
  assert.equal(s.state.kv.get('k'), 'secret chat');
  s.lock();
  assert.deepEqual(await recoveryWraps(adapter), [legacyWrap]);
  await assert.rejects(createVault({ adapter }).unlock('wrong'), { code: 'bad-passphrase' });
});

test('changing the passphrase and adding or removing a passkey keep the unknown wrap', async () => {
  const adapter = await legacyVault();
  const s = await createVault({ adapter }).unlock('first passphrase');
  await s.changePassphrase('first passphrase', 'second passphrase', { iterations: FAST });
  await s.addWrap({ id: 'pk-1', type: 'passkey', createdAt: 2, iv: toB64(new Uint8Array(12)), ct: toB64(new Uint8Array(48)) });
  await s.removeWrap('pk-1');
  s.lock();
  assert.deepEqual(await recoveryWraps(adapter), [legacyWrap]);
  const again = await createVault({ adapter }).unlock('second passphrase');
  assert.equal(again.state.kv.get('k'), 'secret chat');
  again.lock();
  await assert.rejects(createVault({ adapter }).unlock('first passphrase'), { code: 'bad-passphrase' });
});
