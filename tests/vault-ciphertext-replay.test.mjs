import test from 'node:test';
import assert from 'node:assert/strict';
import { createVault, pad, unpad, toB64, fromB64, VaultError } from '../chat/vault/vault.mjs';
import { createMemoryAdapter } from '../chat/vault/vault-db.mjs';

// Ciphertext replay against the vault engine (T542 follow-up; docs/OWNED-CONVERSATION-STORE.md, docs/ENCRYPTION-AT-REST-PLAN.md).
// tests/vault-owned-projection.test.mjs:117 covers old owned ciphertext after destroy + compact. These tests cover what it does not:
//   1. records crossing a header format (plc-vault/1 <-> plc-vault/2) and records copied to another seq or key id (the AAD binds seq and key id);
//   2. old ciphertext put back after an OFF then ON cycle (a new vault key) with the same passphrase;
//   3. an authentic typed owner record that names a generation that is not live (a stale tab, or the chat key re-issued under a new generation).
// Everything runs the real engine over the real memory adapter and real WebCrypto. Records that the engine would never write itself are sealed here with the real
// key bytes and the engine's own AAD rule ("plc-vault/1|seq|keyId"), so they AUTHENTICATE: the refusal under test is the engine's rule, not a failed decryption.

const ITER = 1000;
const enc = new TextEncoder(), dec = new TextDecoder();
const V = (E, extra = {}, thread = null) => ({ format: 1, encounter: { id: E, thread, note: 'n-' + E }, participants: { p1: { id: 'p1', encounter: E, label: 'secret label ' + E } }, events: { ev1: { id: 'ev1', encounter: E, text: 'secret words ' + E } }, holders: { [E + '\u0000h1']: 'p1' }, ...extra });
const fresh = async () => { const adapter = createMemoryAdapter(), vault = createVault({ adapter }); const session = await vault.create('pw', { iterations: ITER }); return { adapter, vault, session }; };
const plan = (base, over = {}) => ({ base, operationId: 'op-' + Math.random(), threads: { put: [], create: [], remove: [], order: undefined }, encounters: { put: [], remove: [] }, standalone: { create: [], destroy: [] }, logical: { v: 1, rev: 1, epoch: 1 }, ...over });
async function seedChat(session, id = 't1') { await session.putThread(id, { id, title: 'chat ' + id, messages: [{ role: 'user', content: 'hi ' + id }] }); await session.setKv('l/chatThreads.order', JSON.stringify([id])); }
async function commitLocal(session, E = 'E1', T = 't1', rev = 1) {
  const r = await session.readChatProjection({ guard: () => true });
  return session.commitChatProjection(plan(r.base, { encounters: { put: [{ id: E, owner: { type: 'thread', id: T }, value: V(E, {}, T) }], remove: [] }, logical: { v: 1, rev, epoch: 1 } }), { guard: () => true });
}
const reopen = (adapter) => createVault({ adapter }).unlock('pw');

// The engine's own record shape and AAD rule, driven with real key bytes (a record that authenticates).
const aad = (seq, keyId) => enc.encode(`plc-vault/1|${seq}|${keyId}`);
async function sealRecord(rawKey, seq, keyId, event) {
  const key = await crypto.subtle.importKey('raw', rawKey, { name: 'AES-GCM' }, false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(seq, keyId) }, key, pad(enc.encode(JSON.stringify(event)))));
  return { seq, keyId, iv: toB64(iv), data: toB64(data) };
}
async function openRecord(rawKey, rec) {
  const key = await crypto.subtle.importKey('raw', rawKey, { name: 'AES-GCM' }, false, ['decrypt']);
  return JSON.parse(dec.decode(unpad(new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(rec.iv), additionalData: aad(rec.seq, rec.keyId) }, key, fromB64(rec.data))))));
}
const adapterWith = async (header, log) => { const a = createMemoryAdapter(); await a.writeHeader(header); await a.replaceLog({ add: log, removeUpTo: 0 }); return a; };
const nextSeq = async (adapter) => (await adapter.readLog()).at(-1).seq + 1;
const plain = (state) => JSON.stringify([...state.kv, ...state.threads, ...state.encounters]);

test('replay 1a: typed records under a plc-vault/1 header are refused (owned-invalid), nothing is applied, the log is kept and not compacted', async () => {
  const { adapter, session } = await fresh();
  await seedChat(session);
  assert.equal((await commitLocal(session)).status, 'committed');
  const header = await adapter.readHeader(), log = await adapter.readLog();
  assert.equal(header.format, 'plc-vault/2');
  const chatKey = session.state.keys.get('c:t1');
  const ownedSeqs = [];
  for (const rec of log) if (rec.keyId === 'c:t1' && (await openRecord(chatKey, rec)).t === 'owned.put') ownedSeqs.push(rec.seq);
  assert.ok(ownedSeqs.length >= 1, 'the log holds at least one owned.put record');

  const v1 = await adapterWith({ ...header, format: 'plc-vault/1' }, log);
  const opened = await createVault({ adapter: v1 }).unlock('pw');
  assert.deepEqual(opened.damaged.map((d) => d.seq), ownedSeqs, 'exactly the typed records are refused');
  assert.ok(opened.damaged.every((d) => d.reason === 'unreadable'));
  assert.equal(opened.state.encounters.size, 0, 'no typed entity is applied under the older header');
  assert.equal(JSON.stringify([...opened.state.encounters]).includes('secret'), false);
  assert.equal(opened.state.threads.get('t1').title, 'chat t1', 'the ordinary chat data of the same log is still read');
  const before = JSON.stringify(await v1.readLog());
  await assert.rejects(() => opened.compact(), (e) => e instanceof VaultError && e.code === 'unsupported-event');
  assert.equal(JSON.stringify(await v1.readLog()), before, 'a refused compaction rewrote nothing');
  assert.equal((await v1.readHeader()).format, 'plc-vault/1', 'the header was not touched');
});

test('replay 1b: plc-vault/1-era records under a plc-vault/2 header read exactly as under their own header; a record copied to another seq or key id is unreadable and applies nothing', async () => {
  // forward: v1-era data (no typed state) behind a semantic-2 header
  const old = await fresh();
  await seedChat(old.session);
  await old.session.setKv('l/plc.prefs.v1', '{"theme":"dark"}');
  const h1 = await old.adapter.readHeader(), log1 = await old.adapter.readLog();
  assert.equal(h1.format, 'plc-vault/1');
  const underV2 = await createVault({ adapter: await adapterWith({ ...h1, format: 'plc-vault/2' }, log1) }).unlock('pw');
  const underV1 = await reopen(old.adapter);
  assert.deepEqual([...underV2.state.kv], [...underV1.state.kv]);
  assert.deepEqual([...underV2.state.threads], [...underV1.state.threads]);
  assert.equal(underV2.damaged.length, 0); assert.equal(underV2.destroyedRecords, 0);
  assert.equal(underV2.state.encounters.size, 0); assert.equal(underV2.state.keyGenerations.size, 0);
  await underV2.compact(); // not unsupported: it compacts

  // copies: the AAD binds seq and key id, so a typed record moved anywhere is refused before it can apply
  const { adapter, session } = await fresh();
  await seedChat(session); await seedChat(session, 't2');
  assert.equal((await commitLocal(session)).status, 'committed');
  const header = await adapter.readHeader(), log = await adapter.readLog();
  const chatKey = session.state.keys.get('c:t1');
  let owned = null;
  for (const rec of log) if (rec.keyId === 'c:t1' && (await openRecord(chatKey, rec)).t === 'owned.put') owned = rec;
  assert.ok(owned);
  const top = log.at(-1).seq;
  const toNewSeq = { ...owned, seq: top + 1 };
  const toOtherKey = { ...owned, seq: top + 2, keyId: 'c:t2' };
  const copies = await adapterWith(header, [...log, toNewSeq, toOtherKey]);
  const s = await createVault({ adapter: copies }).unlock('pw');
  assert.deepEqual(s.damaged.map((d) => [d.seq, d.reason]), [[top + 1, 'unreadable'], [top + 2, 'unreadable']]);
  assert.equal(s.state.encounters.size, 1, 'the one genuine E1 only: nothing was added or doubled');
  assert.deepEqual(s.state.encounters.get('E1').value, V('E1', {}, 't1'));
  assert.equal(s.state.encounters.get('E1').owner.id, 't1', 'no copy moved E1 to another owner');
});

test('replay 2: old ciphertext put back after OFF then ON (same passphrase, a new vault key) is unreadable, accounted for, and never reaches the new vault', async () => {
  const a = await fresh();
  await seedChat(a.session);
  assert.equal((await commitLocal(a.session)).status, 'committed');
  const oldHeader = await a.adapter.readHeader(), oldLog = await a.adapter.readLog();
  assert.ok(oldLog.length >= 4);
  const oldDek = [...a.session.dekBytes()];
  assert.equal(JSON.stringify([...a.session.state.encounters]).includes('secret words E1'), true, 'control: the old vault does hold the secret text');

  await a.adapter.clear();                                     // OFF
  const b = await createVault({ adapter: a.adapter }).create('pw', { iterations: ITER }); // ON: the same passphrase, fresh salt and vault key
  assert.notDeepEqual([...b.dekBytes()], oldDek, 'a new vault key');
  assert.notEqual((await a.adapter.readHeader()).wraps[0].salt, oldHeader.wraps[0].salt, 'a new salt');

  await a.adapter.replaceLog({ add: oldLog, removeUpTo: 0 }); // the old log reappears (a stale tab, a restored copy)
  const re = await reopen(a.adapter);
  assert.equal(re.damaged.length + re.destroyedRecords, oldLog.length, 'every old record is either unreadable or has no key: none is silently ignored');
  assert.ok(re.damaged.length >= 1 && re.damaged.every((d) => d.reason === 'unreadable'), 'the vault-key records fail authentication under the new key');
  assert.equal(re.state.threads.size, 0); assert.equal(re.state.keys.size, 0); assert.equal(re.state.encounters.size, 0); assert.equal(re.state.keyGenerations.size, 0);
  assert.equal(plain(re.state).includes('secret'), false);

  // the new vault keeps working beside the leftover records, even with the same chat id, and still shows nothing of the old one
  await re.setKv('l/plc.prefs.v1', '{"new":true}');
  await re.putThread('t1', { id: 't1', title: 'new chat', messages: [] });
  const again = await reopen(a.adapter);
  assert.equal(again.state.threads.get('t1').title, 'new chat');
  assert.equal(again.state.kv.get('l/plc.prefs.v1'), '{"new":true}');
  assert.equal(again.state.encounters.size, 0);
  assert.equal(plain(again.state).includes('secret'), false);
  assert.equal(again.damaged.length, re.damaged.length, 'no further record became unreadable and none of the old ones became readable');
});

test('replay 3: a typed owner record naming a generation that is not live is refused; a re-issued key purges what the old generation owned; the live generation is the control', async () => {
  // (i) authentic record under the live chat key, but a generation that never existed
  const a = await fresh();
  await seedChat(a.session);
  assert.equal((await commitLocal(a.session)).status, 'committed');
  const g1 = a.session.state.keyGenerations.get('c:t1');
  const chatKey = a.session.state.keys.get('c:t1');
  const forged = await sealRecord(chatKey, await nextSeq(a.adapter), 'c:t1', { t: 'owned.put', kind: 'encounter', id: 'E1', owner: { type: 'thread', id: 't1', generation: 'Z'.repeat(22) }, value: V('E1', { forged: true }, 't1') });
  await a.adapter.append(forged);
  const r1 = await reopen(a.adapter);
  assert.deepEqual(r1.damaged.map((d) => [d.seq, d.reason]), [[forged.seq, 'unreadable']]);
  assert.deepEqual(r1.state.encounters.get('E1').value, V('E1', {}, 't1'), 'the forged value did not replace the genuine one');
  assert.equal(r1.state.encounters.get('E1').owner.generation, g1);
  assert.equal(JSON.stringify([...r1.state.encounters]).includes('forged'), false);
  await assert.rejects(() => r1.compact(), (e) => e.code === 'unsupported-event', 'a refused typed record is never compacted away');

  // (ii) the chat key is re-issued under a new generation (same raw bytes): the old generation's entities go, and the old generation's record can no longer write
  const b = await fresh();
  await seedChat(b.session);
  assert.equal((await commitLocal(b.session)).status, 'committed');
  const gOld = b.session.state.keyGenerations.get('c:t1'), raw = b.session.state.keys.get('c:t1');
  const gNew = 'N'.repeat(22);
  const reissue = await sealRecord(b.session.dekBytes(), await nextSeq(b.adapter), 'dek', { t: 'key.put', id: 'c:t1', raw: toB64(raw), generation: gNew });
  await b.adapter.append(reissue);
  const afterReissue = await reopen(b.adapter);
  assert.equal(afterReissue.state.encounters.size, 0, 'a new generation invalidates everything the old one owned');
  assert.equal(afterReissue.state.keyGenerations.get('c:t1'), gNew);
  assert.equal(afterReissue.state.threads.get('t1').title, 'chat t1', 'the chat itself stays');
  assert.equal(afterReissue.damaged.length, 0);

  const stale = await sealRecord(raw, reissue.seq + 1, 'c:t1', { t: 'owned.put', kind: 'encounter', id: 'E1', owner: { type: 'thread', id: 't1', generation: gOld }, value: V('E1', {}, 't1') });
  const live = await sealRecord(raw, reissue.seq + 2, 'c:t1', { t: 'owned.put', kind: 'encounter', id: 'E2', owner: { type: 'thread', id: 't1', generation: gNew }, value: V('E2', {}, 't1') });
  await b.adapter.append(stale); await b.adapter.append(live);
  const r2 = await reopen(b.adapter);
  assert.deepEqual(r2.damaged.map((d) => [d.seq, d.reason]), [[stale.seq, 'unreadable']], 'only the stale-generation record is refused');
  assert.equal(r2.state.encounters.has('E1'), false, 'the old generation did not come back');
  assert.equal(r2.state.encounters.get('E2').owner.generation, gNew, 'control: the same helper under the live generation is accepted');
  assert.deepEqual(r2.state.encounters.get('E2').value, V('E2', {}, 't1'));
  assert.equal(r2.state.keyGenerations.get('c:t1'), gNew);
  await assert.rejects(() => r2.compact(), (e) => e.code === 'unsupported-event');

  // (iii) an authentic record that names a LIVE owner and a live generation but is sealed under another key (another chat's key, or the vault key) cannot inject an entity
  const c = await fresh();
  await seedChat(c.session); await seedChat(c.session, 't2');
  assert.equal((await commitLocal(c.session)).status, 'committed');
  const live1 = c.session.state.keyGenerations.get('c:t1');
  const claim = (id) => ({ t: 'owned.put', kind: 'encounter', id, owner: { type: 'thread', id: 't1', generation: live1 }, value: V(id, {}, 't1') });
  const underOtherChat = await sealRecord(c.session.state.keys.get('c:t2'), await nextSeq(c.adapter), 'c:t2', claim('EX1'));
  await c.adapter.append(underOtherChat);
  const underVaultKey = await sealRecord(c.session.dekBytes(), underOtherChat.seq + 1, 'dek', claim('EX2'));
  await c.adapter.append(underVaultKey);
  const underOwner = await sealRecord(c.session.state.keys.get('c:t1'), underOtherChat.seq + 2, 'c:t1', claim('EX3'));
  await c.adapter.append(underOwner);
  const r3 = await reopen(c.adapter);
  assert.deepEqual(r3.damaged.map((d) => [d.seq, d.reason]), [[underOtherChat.seq, 'unreadable'], [underVaultKey.seq, 'unreadable']]);
  assert.deepEqual([...r3.state.encounters.keys()].sort(), ['E1', 'EX3'], 'EX1 and EX2 were refused; the same claim sealed under its own owner key (control) is accepted');
  await assert.rejects(() => r3.compact(), (e) => e.code === 'unsupported-event');
});
