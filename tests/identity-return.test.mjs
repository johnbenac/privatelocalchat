import test from 'node:test';
import assert from 'node:assert/strict';
import { receiveIdentityReturn } from '../chat/connections/identity-return.mjs';
import { isVerifiedIdentityHandoff } from '../chat/connections/identity-flow.mjs';
import { createIdentityLinkStore } from '../chat/connections/link-store.mjs';
import { createMemoryAdapter } from '../chat/vault/vault-db.mjs';
import { createAppStorage, memoryStorage } from '../chat/vault/vault-store.mjs';
import { createVault } from '../chat/vault/vault.mjs';
import { signersFromRoots, verifySuccession } from '../vendor/identity/issuer-verifier/issuer.mjs';
import { now, provider, signDiscovery, signHandoff, signKeySet, signSuccession } from './helpers/fixture-issuer.mjs';
import { createLockTable, providedLease } from './helpers/web-locks-fake.mjs';

const origin = 'https://plc.example.test';
const url = new URL('/connect/return', origin);
url.search = new URLSearchParams({ code: 'c'.repeat(43), state: 's'.repeat(43), iss: provider.issuer });
const keys = signKeySet();
const documents = new Map([
  [provider.issuer + '/.well-known/cosmoshot-issuer', JSON.stringify(signDiscovery(keys))],
  [provider.issuer + '/identity/keys', JSON.stringify(keys)]
]);

function rig(overrides = {}) {
  const calls = [];
  async function finishHandoff(config) {
    calls.push('finish');
    assert.equal(config.redirectUri, origin + '/connect/return');
    assert.deepEqual(config.scopes, ['recognise']);
    return signHandoff();
  }
  async function fetchDocument(address, options) {
    calls.push(address);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.signal.aborted, false);
    assert.ok(documents.has(address));
    return new Response(documents.get(address));
  }
  return {
    calls,
    receive: () => receiveIdentityReturn({
      url, providers: [provider], finishHandoff, fetchDocument,
      clearReturn: () => calls.push('clear'),
      now: () => now, ...overrides
    })
  };
}

test('a verified return holds exactly one in-memory write capability', async () => {
  const r = rig();
  const received = await r.receive();
  assert.equal(received.ok, true);
  assert.equal(r.calls[0], 'finish');
  assert.deepEqual(new Set(r.calls.slice(1)), new Set(documents.keys()));
  const proofs = [];
  const store = { async add(proof) { proofs.push(proof); return { ok: true, status: 'linked' }; } };
  const results = await Promise.all([received.save(store), received.save(store)]);
  assert.deepEqual(results, [{ ok: true, status: 'linked' }, { ok: false, code: 'no-pending-link' }]);
  assert.equal(proofs.length, 1);
  assert.ok(isVerifiedIdentityHandoff(proofs[0]));
  assert.equal(proofs[0].link.subject, 'fixture-subject');
  assert.equal(JSON.stringify(received), '{"ok":true}');
});

test('an abandoned return cannot write after its proof is cancelled', async () => {
  const received = await rig().receive();
  received.cancel();
  assert.deepEqual(await received.save({ add() { assert.fail('cancelled proof was used'); } }),
    { ok: false, code: 'no-pending-link' });
});

test('wrong path, issuer, duplicate state, and fragment never reach the client', async () => {
  for (const address of [
    url.href.replace('/connect/return', '/'),
    url.href.replace(encodeURIComponent(provider.issuer), 'https%3A%2F%2Fforeign.example.test'),
    url.href + '&state=' + 's'.repeat(43),
    url.href + '#code'
  ]) {
    const r = rig({ url: new URL(address) });
    assert.deepEqual(await r.receive(), { ok: false, code: 'invalid-callback' });
    assert.deepEqual(r.calls, ['clear']);
  }
});

test('a client refusal never reads documents and clears the callback', async () => {
  const r = rig({ finishHandoff() { throw new Error('fixture state already consumed'); } });
  assert.deepEqual(await r.receive(), { ok: false, code: 'exchange-refused' });
  assert.deepEqual(r.calls, ['clear']);
});

test('an oversized streamed document never yields a write capability', async () => {
  const r = rig({ fetchDocument: async () => new Response('x'.repeat(32 * 1024 + 1)) });
  assert.deepEqual(await r.receive(), { ok: false, code: 'identity-documents-unavailable' });
});

test('a mismatched provider response never yields a write capability', async () => {
  const r = rig({ finishHandoff: async () => ({ ...signHandoff(), subject: 'wrong-subject' }) });
  assert.deepEqual(await r.receive(), { ok: false, code: 'subject-mismatch' });
});

test('a valid root succession in either callback document leaves an existing encrypted link unchanged', async () => {
  const succession = JSON.stringify(signSuccession());
  const verified = verifySuccession(succession, {
    signers: signersFromRoots(provider.rootKeys), now: Math.floor(now / 1000)
  });
  assert.equal(verified.ok, true);
  assert.equal(verified.new, 'fixture-next-root');

  const adapter = createMemoryAdapter();
  const session = await createVault({ adapter }).create('synthetic succession test', { iterations: 1000 });
  const realLocal = memoryStorage();
  const app = createAppStorage({ realLocal, realSession: memoryStorage() });
  app.attach(session, { writer: true, lease: providedLease(), adapter });
  const links = createIdentityLinkStore({
    storage: app.local, vault: app, vaultAdapter: adapter, locks: createLockTable().page('succession'),
    now: () => now
  });
  try {
    const accepted = await rig().receive();
    assert.equal((await accepted.save(links)).status, 'linked');
    const beforeLinks = await links.read();
    assert.equal(beforeLinks.links.length, 1);
    const beforeVault = adapter.raw();

    for (const address of documents.keys()) {
      const received = await rig({
        fetchDocument: async requested => new Response(requested === address ? succession : documents.get(requested)),
        cache: { write() { assert.fail('a succession must not reach the cache'); } }
      }).receive();
      assert.deepEqual(received, { ok: false, code: 'bad-record' }, address);
      assert.deepEqual(adapter.raw(), beforeVault, address);
      assert.deepEqual(await links.read(), beforeLinks, address);
    }
  } finally {
    session.lock();
  }
});

test('an unavailable issuer can use a previously cached pair only after verifying it again', async () => {
  const cache = {
    async read() {
      return { discovery: documents.get(provider.issuer + '/.well-known/cosmoshot-issuer'),
        keySet: documents.get(provider.issuer + '/identity/keys') };
    },
    async write() { assert.fail('fallback cannot renew a cache entry'); }
  };
  const fetchDocument = async () => new Response(null, { status: 503 });
  const received = await rig({ cache, fetchDocument }).receive();
  assert.equal(received.ok, true);
  assert.deepEqual(await received.save({ async add(proof) {
    assert.ok(isVerifiedIdentityHandoff(proof));
    return { ok: true };
  } }), { ok: true });
  const cached = await cache.read();
  const invalid = await rig({ cache: { async read() { return { ...cached, discovery: '{}' }; } }, fetchDocument }).receive();
  assert.equal(invalid.ok, false);
});

test('oversized online documents do not fall back to a cache entry', async () => {
  const cache = { async read() { assert.fail('malformed online response prompted a cache read'); } };
  const received = await rig({ cache, fetchDocument: async () => new Response('x'.repeat(32769)) }).receive();
  assert.deepEqual(received, { ok: false, code: 'identity-documents-unavailable' });
});

test('an unavailable key endpoint cannot hide an oversized discovery response', async () => {
  const cache = { async read() { assert.fail('oversized discovery prompted a cache read'); } };
  const received = await rig({ cache, fetchDocument: async address => {
    if (address.endsWith('/identity/keys')) return new Response(null, { status: 503 });
    return new Response('x'.repeat(32769));
  } }).receive();
  assert.deepEqual(received, { ok: false, code: 'identity-documents-unavailable' });
});
