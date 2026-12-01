import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSiteConfig, clientConfig, siteConfigScript } from '../scripts/public-site.mjs';

const provider = {
  id: 'fixture',
  label: 'Identity fixture',
  issuer: 'https://issuer.example.test',
  clientId: 'fixture-client',
  rootKeys: [{
    kid: 'fixture-root',
    ed25519: Buffer.alloc(32, 1).toString('base64url'),
    mldsa65: Buffer.alloc(1952, 2).toString('base64url')
  }],
  endpoints: { serviceOrigin: 'https://service.example.test' }
};

test('identity provider configuration is omitted without an explicit list', () => {
  for (const config of [{}, { identityProviders: null }, { identityProviders: [] }]) {
    assert.equal(Object.hasOwn(clientConfig(checkSiteConfig(config)), 'identityProviders'), false);
    assert.doesNotMatch(siteConfigScript(checkSiteConfig(config)), /identityProviders/);
  }
});

test('each site can pass pinned identity providers to the app', () => {
  const config = checkSiteConfig({ identityProviders: [provider] });
  assert.deepEqual(clientConfig(config).identityProviders, [provider]);
  assert.match(siteConfigScript(config), /https:\/\/issuer\.example\.test/);
});

test('malformed trust lists are rejected before they can reach the app', () => {
  for (const identityProviders of [
    {},
    [null],
    [provider, { ...provider, issuer: 'https://other.example.test' }],
    [provider, { ...provider, id: 'other' }],
    [{ ...provider, issuer: 'http://issuer.example.test' }],
    [{ ...provider, issuer: 'https://issuer.example.test/path' }],
    [{ ...provider, issuer: 'https://user@issuer.example.test' }],
    [{ ...provider, label: '</script>' }],
    [{ ...provider, clientId: 7 }],
    [{ ...provider, unexpected: true }],
    [{ ...provider, endpoints: { serviceOrigin: 'https://service.example.test/path' } }],
    [{ ...provider, rootKeys: [] }],
    [{ ...provider, rootKeys: [provider.rootKeys[0], provider.rootKeys[0]] }],
    [{ ...provider, rootKeys: [{ ...provider.rootKeys[0], kid: 7 }] }],
    [{ ...provider, rootKeys: [{ ...provider.rootKeys[0], ed25519: 'wrong' }] }],
    [{ ...provider, rootKeys: [{ ...provider.rootKeys[0], mldsa65: provider.rootKeys[0].mldsa65 + '=' }] }]
  ]) {
    assert.throws(() => checkSiteConfig({ identityProviders }), /identityProviders/);
  }
});
