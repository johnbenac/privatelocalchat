import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSiteConfig, clientConfig, siteConfigScript } from '../scripts/public-site.mjs';

import { identityFixture as provider } from './helpers/identity-site.mjs';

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
  const withLibrary = { ...provider, libraryOrigin: 'https://library.example.test' };
  assert.deepEqual(clientConfig(checkSiteConfig({ identityProviders: [withLibrary] })).identityProviders, [withLibrary]);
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
    ...['http://library.example.test', 'https://library.example.test/path', 'https://user@library.example.test', 7, null].map(libraryOrigin => [{ ...provider, libraryOrigin }]),
    [{ ...provider, rootKeys: [] }],
    [{ ...provider, rootKeys: [provider.rootKeys[0], provider.rootKeys[0]] }],
    [{ ...provider, rootKeys: [{ ...provider.rootKeys[0], kid: 7 }] }],
    [{ ...provider, rootKeys: [{ ...provider.rootKeys[0], ed25519: 'wrong' }] }],
    [{ ...provider, rootKeys: [{ ...provider.rootKeys[0], mldsa65: provider.rootKeys[0].mldsa65 + '=' }] }]
  ]) {
    assert.throws(() => checkSiteConfig({ identityProviders }), /identityProviders/);
  }
});
