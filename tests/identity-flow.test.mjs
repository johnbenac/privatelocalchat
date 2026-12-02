import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { checkSiteConfig } from '../scripts/public-site.mjs';
import {
  IDENTITY_DOCUMENT_MAX_BYTES, identityDocumentUrls, identityHandoffConfig, verifyIdentityHandoff
} from '../chat/connections/identity-flow.mjs';
import {
  advertisedEndpoints, alternateRoots, now, provider, signDiscovery, signHandoff, signKeySet
} from './helpers/fixture-issuer.mjs';

const keys = signKeySet();
const discovery = signDiscovery(keys);
const good = {
  provider, discovery: JSON.stringify(discovery), keySet: JSON.stringify(keys),
  handoff: signHandoff(), now
};
const verify = overrides => verifyIdentityHandoff({ ...good, ...overrides });
const expectRefusal = async (overrides, stage, code) => {
  const result = await verify(overrides);
  assert.deepEqual(result, { ok: false, stage, code });
};

test('a selected provider prepares the exact recognition-only client and document URLs', () => {
  assert.deepEqual(identityHandoffConfig(provider, 'https://plc.example.test'), {
    ok: true,
    config: {
      identityOrigin: provider.issuer,
      serviceOrigin: provider.endpoints.serviceOrigin,
      clientId: provider.clientId,
      redirectUri: 'https://plc.example.test/connect/return',
      audience: provider.clientId,
      scopes: ['recognise']
    }
  });
  assert.deepEqual(identityDocumentUrls(provider), {
    ok: true,
    discovery: provider.issuer + '/.well-known/cosmoshot-issuer',
    keySet: provider.issuer + '/identity/keys'
  });
  assert.equal(identityHandoffConfig({ ...provider, endpoints: undefined }, 'http://127.0.0.1:1337')
    .config.serviceOrigin, provider.issuer);
  for (const origin of ['https://plc.example.test/path', 'http://plc.example.test', 'https://x@plc.example.test']) {
    assert.equal(identityHandoffConfig(provider, origin).ok, false);
  }
  assert.equal(identityDocumentUrls({ ...provider, issuer: 'http://127.0.0.1' }).ok, false);
});

test('a genuine handoff produces only the minimum link and a deadline for its use', async () => {
  const handoff = signHandoff({ name: '<strong>Display</strong>' });
  const proof = await verify({ handoff });
  assert.deepEqual(proof, {
    ok: true,
    link: { issuer: provider.id, subject: 'fixture-subject', linkedAt: now, via: 'handoff' },
    validUntil: (Math.floor(now / 1000) + 100) * 1000,
    documentsValidUntil: (Math.floor(now / 1000) + 100) * 1000
  });
  assert.ok(Object.isFrozen(proof) && Object.isFrozen(proof.link));
});

test('assertions are bound to the pinned key set, issuer, audience and recognition scope', async () => {
  const cases = [
    [signHandoff({}, { forged: true }), 'bad-signature'],
    [signHandoff({ kid: 'unlisted-key' }), 'unknown-key'],
    [signHandoff({ iss: 'https://other.example.test' }), 'wrong-issuer'],
    [signHandoff({ aud: 'other-client' }), 'wrong-audience'],
    [signHandoff({ scopes: ['display-name'] }), 'wrong-scope'],
    [signHandoff({ scopes: ['recognise', 'display-name'] }), 'wrong-scope'],
    [signHandoff({ created: Math.floor(now / 1000) + 1 }), 'not-yet-valid'],
    [signHandoff({ created: Math.floor(now / 1000) - 10, expires: Math.floor(now / 1000) }), 'expired'],
    [signHandoff({ expires: Math.floor(now / 1000) + 3601 }), 'bad-lifetime'],
    [signHandoff({ name: 'a'.repeat(65) }), 'bad-record'],
    [signHandoff({ vault: { command: 'lock' } }), 'unknown-field']
  ];
  for (const [handoff, code] of cases) await expectRefusal({ handoff }, 'assertion', code);

  const revokedKeys = signKeySet({}, { status: 'revoked' });
  await expectRefusal({
    keySet: JSON.stringify(revokedKeys), discovery: JSON.stringify(signDiscovery(revokedKeys))
  }, 'assertion', 'unknown-key');
});

test('strictly bounded text is passed to the verifier', async () => {
  const overflow = 'x'.repeat(IDENTITY_DOCUMENT_MAX_BYTES + 1);
  const unicodeOverflow = 'é'.repeat(IDENTITY_DOCUMENT_MAX_BYTES / 2 + 1);
  await expectRefusal({ discovery: overflow }, 'discovery', 'document-too-large');
  await expectRefusal({ keySet: unicodeOverflow }, 'key-set', 'document-too-large');
  await expectRefusal({ handoff: { ...good.handoff, assertion: overflow } }, 'assertion', 'document-too-large');
  await expectRefusal({ discovery: {} }, 'discovery', 'invalid-document');
  await expectRefusal({ discovery: '\ud800' }, 'discovery', 'invalid-document');
});

test('signed discovery is pinned to its exact key set, issuer, suite and configured endpoints', async () => {
  await expectRefusal({ provider: { ...provider, rootKeys: alternateRoots } }, 'key-set', 'bad-signature');
  const foreign = signKeySet({ subject: 'https://other.example.test' });
  await expectRefusal({ keySet: JSON.stringify(foreign) }, 'key-set', 'wrong-issuer');
  await expectRefusal({ keySet: JSON.stringify(signKeySet({ version: 2 })) }, 'discovery', 'key-set-mismatch');
  await expectRefusal({
    discovery: JSON.stringify(signDiscovery(keys, {
      endpoints: { ...advertisedEndpoints, token: 'https://other.example.test/identity/exchange' }
    }))
  }, 'discovery', 'wrong-endpoints');
  await expectRefusal({
    discovery: JSON.stringify(signDiscovery(keys, { suites: ['L1'] }))
  }, 'discovery', 'recognition-suite-unavailable');

  const downgraded = { ...discovery, record: { ...discovery.record, suite: 'S1' } };
  await expectRefusal({ discovery: JSON.stringify(downgraded) }, 'discovery', 'suite-too-weak');
});

test('draft.1 handoff metadata carries no authority beyond its checked assertion', async () => {
  await expectRefusal({ handoff: { ...good.handoff, subject: 'someone-else' } }, 'handoff', 'subject-mismatch');
  for (const changes of [
    { clientId: 'other-client' }, { expiresAt: now }, { version: 2 }, { token: 'unexpected' }
  ]) {
    await expectRefusal({ handoff: { ...good.handoff, ...changes } }, 'handoff', 'invalid-handoff');
  }
  await expectRefusal({ now: NaN }, 'configuration', 'invalid-provider-or-time');
});

test('the build and runtime share the signed issuer origin boundary', async () => {
  const longHost = length => ['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(length)].join('.');
  const atLimit = 'https://' + longHost(56);
  const overLimit = 'https://' + longHost(57);
  assert.equal(atLimit.length, 256);
  assert.equal(overLimit.length, 257);
  const configure = overrides => ({ ...provider, label: 'Identity fixture', ...overrides });
  const accepted = configure({ issuer: atLimit });
  assert.doesNotThrow(() => checkSiteConfig({ identityProviders: [accepted] }));
  assert.equal(identityDocumentUrls(accepted).ok, true);
  const keySet = signKeySet({ subject: atLimit });
  const boundaryDiscovery = signDiscovery(keySet, {
    endpoints: {
      authorization: atLimit + '/',
      keys: atLimit + '/identity/keys',
      token: atLimit + '/identity/exchange',
      service: advertisedEndpoints.service
    }
  });
  const proof = await verify({
    provider: accepted, keySet: JSON.stringify(keySet),
    discovery: JSON.stringify(boundaryDiscovery), handoff: signHandoff({ iss: atLimit })
  });
  assert.equal(proof.ok, true);

  for (const bad of [
    configure({ issuer: overLimit }),
    configure({ issuer: 'https://[::1]' }),
    configure({ issuer: 'https://not_valid.example' }),
    configure({ endpoints: { serviceOrigin: 'https://[::1]' } })
  ]) {
    assert.throws(() => checkSiteConfig({ identityProviders: [bad] }), /identityProviders/);
    assert.equal(identityDocumentUrls(bad).ok, false);
  }
  assert.equal(identityHandoffConfig(provider, 'http://[::1]:1137').ok, true);
});

test('the candidate expires with the earliest part of the verified proof', async () => {
  const seconds = Math.floor(now / 1000);
  const shorter = signKeySet({ expires: seconds + 10 });
  const shortDiscovery = signDiscovery(keys, { expires: seconds + 20 });
  const cases = [
    [{ handoff: { ...good.handoff, expiresAt: now + 1000 } }, now + 1000],
    [{ handoff: signHandoff({ expires: seconds + 5 }) }, (seconds + 5) * 1000],
    [{ keySet: JSON.stringify(shorter), discovery: JSON.stringify(signDiscovery(shorter)) }, (seconds + 10) * 1000],
    [{ discovery: JSON.stringify(shortDiscovery) }, (seconds + 20) * 1000]
  ];
  for (const [override, earliest] of cases) {
    assert.equal((await verify(override)).validUntil, earliest);
  }
  const expired = signDiscovery(keys, { expires: seconds });
  await expectRefusal({ discovery: JSON.stringify(expired) }, 'discovery', 'expired');
});

test('an older browser receives a structured capability refusal before loading the verifier', () => {
  const output = execFileSync(process.execPath, ['--input-type=module', '--eval', `
    delete String.prototype.isWellFormed;
    const { verifyIdentityHandoff } = await import('./chat/connections/identity-flow.mjs');
    const result = await verifyIdentityHandoff({
      provider: { id: 'fixture', clientId: 'client', issuer: 'https://issuer.example.test' },
      now: 1
    });
    console.log(JSON.stringify(result));
  `], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(output), { ok: false, stage: 'configuration', code: 'unsupported-browser' });
});
