import test from 'node:test';
import assert from 'node:assert/strict';
import { createVault } from '../chat/vault/vault.mjs';
import { createMemoryAdapter } from '../chat/vault/vault-db.mjs';
import { createAndMigrate, memoryStorage, readPlaintext } from '../chat/vault/vault-store.mjs';
import { generateRecoveryCode, normalizeRecoveryCode, recoverySecret, formatRecoveryCode, sameRecoveryCode } from '../chat/vault/recovery.mjs';

const FAST = 1000;

test('a recovery code is 8 groups of 4, parses back to the same 20 bytes, and forgives typing habits', () => {
  const bytes = Uint8Array.from({ length: 20 }, (_, i) => i * 13 + 1);
  const code = generateRecoveryCode(() => bytes);
  assert.match(code, /^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.deepEqual([...recoverySecret(code)], [...bytes]);
  assert.deepEqual([...recoverySecret(code.toLowerCase().replaceAll('-', ' '))], [...bytes]);
  assert.equal(formatRecoveryCode(code.replaceAll('-', '')), code);
  assert.ok(sameRecoveryCode(code, code.toLowerCase()));
  // O reads as 0, I and L as 1: the two spellings are the same code
  assert.equal(normalizeRecoveryCode('0'.repeat(31) + '1'), normalizeRecoveryCode('O'.repeat(31) + 'L'));
});

test('things that are not a recovery code are refused', () => {
  for (const bad of ['', 'abcd', null, undefined, 'U'.repeat(32), '0'.repeat(31), '0'.repeat(33), 'ABCD-EFGH-JKMN-PQRS-TVWX-YZ01-2345-678!']) {
    assert.equal(recoverySecret(bad), null, String(bad));
  }
});

test('two fresh codes differ (160 random bits)', () => {
  assert.notEqual(generateRecoveryCode(), generateRecoveryCode());
});

test('the recovery code opens the vault; a wrong code does not; the passphrase still works', async () => {
  const adapter = createMemoryAdapter(), vault = createVault({ adapter });
  const code = generateRecoveryCode();
  const s = await vault.create('first passphrase', { iterations: FAST, recoverySecret: recoverySecret(code) });
  await s.setKv('k', 'secret chat');
  s.lock();
  const header = await adapter.readHeader();
  assert.equal(header.wraps.filter((w) => w.type === 'recovery').length, 1);
  assert.equal(JSON.stringify(header).includes(code.slice(0, 8)), false, 'the code itself is never stored');
  const viaCode = await createVault({ adapter }).unlockWithRecovery(recoverySecret(code));
  assert.equal(viaCode.state.kv.get('k'), 'secret chat');
  await assert.rejects(createVault({ adapter }).unlockWithRecovery(recoverySecret(generateRecoveryCode())), { code: 'bad-recovery' });
  await assert.rejects(createVault({ adapter }).unlockWithRecovery(recoverySecret(generateRecoveryCode())), /recovery code/);
  // a recovery code is not a passphrase and a passphrase is not a recovery code
  await assert.rejects(createVault({ adapter }).unlock(code), { code: 'bad-passphrase' });
  const viaPass = await createVault({ adapter }).unlock('first passphrase');
  assert.equal(viaPass.state.kv.get('k'), 'secret chat');
  viaCode.lock(); viaPass.lock();
});

test('opening with the recovery code and choosing a new passphrase: the old passphrase stops, the code and the data stay', async () => {
  const adapter = createMemoryAdapter(), vault = createVault({ adapter });
  const code = generateRecoveryCode();
  await (await vault.create('forgotten', { iterations: FAST, recoverySecret: recoverySecret(code) })).setKv('k', 'v');
  const s = await createVault({ adapter }).unlockWithRecovery(recoverySecret(code));
  await s.resetPassphrase('brand new passphrase', { iterations: FAST });
  s.lock();
  await assert.rejects(createVault({ adapter }).unlock('forgotten'), { code: 'bad-passphrase' });
  const again = await createVault({ adapter }).unlock('brand new passphrase');
  assert.equal(again.state.kv.get('k'), 'v');
  again.lock();
  const viaCode = await createVault({ adapter }).unlockWithRecovery(recoverySecret(code));
  assert.equal(viaCode.state.kv.get('k'), 'v');
  viaCode.lock();
});

test('making a new recovery code retires the old one; clearing it leaves the passphrase', async () => {
  const adapter = createMemoryAdapter(), vault = createVault({ adapter });
  const oldCode = generateRecoveryCode(), newCode = generateRecoveryCode();
  const s = await vault.create('pw', { iterations: FAST, recoverySecret: recoverySecret(oldCode) });
  await s.setRecovery(recoverySecret(newCode));
  assert.equal((await adapter.readHeader()).wraps.filter((w) => w.type === 'recovery').length, 1);
  await assert.rejects(createVault({ adapter }).unlockWithRecovery(recoverySecret(oldCode)), { code: 'bad-recovery' });
  (await createVault({ adapter }).unlockWithRecovery(recoverySecret(newCode))).lock();
  await s.setRecovery(null);
  assert.equal((await adapter.readHeader()).wraps.some((w) => w.type === 'recovery'), false);
  await assert.rejects(createVault({ adapter }).unlockWithRecovery(recoverySecret(newCode)), { code: 'bad-recovery' });
  (await createVault({ adapter }).unlock('pw')).lock();
});

test('changing the passphrase keeps the recovery wrap; a vault with no recovery code has none to offer', async () => {
  const adapter = createMemoryAdapter(), vault = createVault({ adapter });
  const code = generateRecoveryCode();
  const s = await vault.create('pw', { iterations: FAST, recoverySecret: recoverySecret(code) });
  await s.changePassphrase('pw', 'pw2', { iterations: FAST });
  (await createVault({ adapter }).unlockWithRecovery(recoverySecret(code))).lock();
  const none = createMemoryAdapter();
  await createVault({ adapter: none }).create('pw', { iterations: FAST });
  await assert.rejects(createVault({ adapter: none }).unlockWithRecovery(recoverySecret(code)), { code: 'bad-recovery' });
});

test('an older reader, which only knows passphrase and passkey wraps, still opens a vault that carries a recovery wrap', async () => {
  const adapter = createMemoryAdapter(), vault = createVault({ adapter });
  await vault.create('pw', { iterations: FAST, recoverySecret: recoverySecret(generateRecoveryCode()) });
  const header = await adapter.readHeader();
  // what a build without recovery does: look only at type "passphrase" wraps. The format number is unchanged, so it is not refused either.
  assert.equal(header.format, 'plc-vault/1');
  assert.ok(header.wraps.some((w) => w.type === 'passphrase'));
  (await createVault({ adapter }).unlock('pw')).lock();
});

test('a turn-on that stopped half way is finished by the same passphrase, and only by it; the unencrypted copy is never touched', async () => {
  const adapter = createMemoryAdapter();
  const realLocal = memoryStorage({ chatThreads: JSON.stringify([{ id: 'a', title: 'one', messages: [{ role: 'user', content: 'hi' }] }]), 'plc.prefs.v1': '{"x":1}' });
  const realSession = memoryStorage();
  const before = JSON.stringify(readPlaintext(realLocal, realSession));
  // the first attempt dies after the header exists and before the marker: simulate with a guard that stops it at the first stored record
  let calls = 0;
  const guard = () => ++calls < 4;
  await assert.rejects(createAndMigrate({ passphrase: 'pw', adapter, realLocal, realSession, iterations: FAST, guard }), (e) => e.code === 'session-changed');
  await createVault({ adapter }).create('x', { iterations: FAST }).then(() => assert.fail('a vault must be there'), (e) => assert.equal(e.code, 'exists'));
  // a different passphrase does not open it, and changes nothing
  await assert.rejects(createAndMigrate({ passphrase: 'other', adapter, realLocal, realSession, iterations: FAST, resume: true }), { code: 'interrupted' });
  const code = generateRecoveryCode();
  const done = await createAndMigrate({ passphrase: 'pw', adapter, realLocal, realSession, iterations: FAST, resume: true, recoverySecret: recoverySecret(code) });
  assert.equal(JSON.stringify(readPlaintext(realLocal, realSession)), before, 'the unencrypted copy is exactly as it was');
  assert.equal(done.session.state.threads.get('a').title, 'one');
  assert.ok(realLocal.getItem('plc.vault.v1'), 'the marker is written last');
  done.session.lock();
  (await createVault({ adapter }).unlockWithRecovery(recoverySecret(code))).lock();
});
