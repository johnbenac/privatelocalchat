import test from 'node:test';
import assert from 'node:assert/strict';
import { receiveIdentityReturn } from '../chat/connections/identity-return.mjs';
import { isVerifiedIdentityHandoff } from '../chat/connections/identity-flow.mjs';
import { now, provider, signDiscovery, signHandoff, signKeySet } from './helpers/fixture-issuer.mjs';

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
