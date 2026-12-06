import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryStorage } from '../chat/vault/vault-store.mjs';
import { OFFER_KEY, MAX_OFFERS, REOFFER_MS, stampProfile, readOffer, offerDue, noteShown, noteNever, noteChoice, noteSetupStarted, noteSetupFinished, setupInterrupted } from '../chat/vault/first-run-offer.mjs';

const none = async () => [];
const dbs = (...names) => async () => names.map((name) => ({ name }));
const DAY = 24 * 3600 * 1000;

test('an empty profile is new; the same start twice does not change the record', async () => {
  const s = memoryStorage();
  const first = await stampProfile({ realLocal: s, databases: none, now: 1000 });
  assert.equal(first.profile, 'new'); assert.equal(first.state, 'pending');
  s.setItem('chatThreads', '[]'); // the app saved something afterwards: the verdict does not move
  const second = await stampProfile({ realLocal: s, databases: none, now: 9999 });
  assert.deepEqual(second, first);
});

test('doubt means existing: any key, a document or vault database, a browser that cannot list databases, a failing check', async () => {
  for (const [label, storage, databases] of [
    ['a chat key', memoryStorage({ chatThreads: '[]' }), none],
    ['an unknown key', memoryStorage({ 'something.else': '1' }), none],
    ['a lock', memoryStorage({ 'plc.lock.v1': '{}' }), none],
    ['the reminder switched off', memoryStorage({ 'plc.lockSplash.v1': 'off' }), none],
    ['a documents database', memoryStorage(), dbs('plc-docs')],
    ['a vault database', memoryStorage(), dbs('plc-vault')],
    ['no way to list databases', memoryStorage(), null],
    ['a listing that fails', memoryStorage(), async () => { throw new Error('no'); }],
  ]) {
    const r = await stampProfile({ realLocal: storage, databases, now: 1 });
    assert.equal(r.profile, 'existing', label);
    assert.equal(offerDue({ record: r, now: 5 * DAY * 100 }), false, label);
  }
});

test('the format record the app writes by itself does not make a profile existing', async () => {
  const s = memoryStorage({ 'plc.formats.v1': '{}' });
  assert.equal((await stampProfile({ realLocal: s, databases: none })).profile, 'new');
});

test('storage that cannot be written gives no record and so never an offer', async () => {
  const broken = { length: 0, key: () => null, getItem: () => null, setItem() { throw new Error('full'); } };
  assert.equal(await stampProfile({ realLocal: broken, databases: none }), null);
  assert.equal(offerDue({ record: null }), false);
  assert.equal(await stampProfile({ realLocal: null }), null);
});

test('a new profile is offered at once; skipping asks again after a week, at most three times; no thanks ends it', async () => {
  const s = memoryStorage();
  let r = await stampProfile({ realLocal: s, databases: none, now: 0 });
  assert.equal(offerDue({ record: r, now: 1 }), true);
  r = noteShown(s, 10);                                 // shown once, no answer yet (the page may have been closed)
  assert.equal(offerDue({ record: r, now: 11 }), false, 'not again on the very next start');
  assert.equal(offerDue({ record: r, now: 10 + REOFFER_MS - 1 }), false);
  assert.equal(offerDue({ record: r, now: 10 + REOFFER_MS }), true);
  r = noteShown(s, 10 + REOFFER_MS);
  r = noteShown(s, 10 + 2 * REOFFER_MS);
  assert.equal(r.offers, MAX_OFFERS);
  assert.equal(offerDue({ record: r, now: 10 + 99 * REOFFER_MS }), false, 'a limit on how often a person is asked');
  const t = memoryStorage(); await stampProfile({ realLocal: t, databases: none, now: 0 });
  noteNever(t);
  assert.equal(offerDue({ record: readOffer(t), now: 10 ** 12 }), false);
});

test('never offered with a vault, a passcode, after turning it on or off, or to an unknown state', async () => {
  const s = memoryStorage(); const r = await stampProfile({ realLocal: s, databases: none, now: 0 });
  assert.equal(offerDue({ record: r, vaultActive: true }), false);
  assert.equal(offerDue({ record: r, lockConfigured: true }), false);
  assert.equal(offerDue({ record: noteChoice(s, 'on') }), false);
  assert.equal(offerDue({ record: noteChoice(s, 'off') }), false);
  assert.equal(offerDue({ record: { ...r, state: 'something-new' } }), false);
});

test('an unreadable or foreign record is no record', () => {
  for (const text of ['', 'x', '{"v":2}', '[]', 'null']) { const s = memoryStorage({ [OFFER_KEY]: text }); assert.equal(readOffer(s), null, text); }
});

test('a started turn-on is remembered until it finishes', async () => {
  const s = memoryStorage(); await stampProfile({ realLocal: s, databases: none, now: 0 });
  assert.equal(setupInterrupted(s), false);
  noteSetupStarted(s); assert.equal(setupInterrupted(s), true);
  noteSetupFinished(s); assert.equal(setupInterrupted(s), false);
  assert.equal(readOffer(s).profile, 'new');
});
