import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createIdentityDiscoveryCache, IDENTITY_DISCOVERY_KEY
} from '../chat/connections/identity-discovery-cache.mjs';
import { memoryStorage } from '../chat/vault/vault-store.mjs';
import { createLockTable } from './helpers/web-locks-fake.mjs';

const providers = Array.from({ length: 16 }, (_, index) => ({
  id: 'issuer-' + index, issuer: 'https://issuer-' + index + '.example.test'
}));
const vaultAdapter = { async readHeader() { return null; } };
const pair = { discovery: 'signed discovery fixture', keySet: 'signed keys fixture', expiresAt: 200 };

test('cache exposes only bounded entries for active configured issuers', async () => {
  const storage = memoryStorage();
  const locks = createLockTable().page('cache');
  const vault = { active: false, protected: false };
  let time = 100;
  const make = list => createIdentityDiscoveryCache({ storage, vault, providers: list, locks, vaultAdapter, now: () => time });
  const cache = make(providers);
  for (const provider of providers.slice(0, 9)) assert.equal(await cache.write(provider, pair), true);
  assert.equal(await cache.read(providers[0]), null);
  assert.equal((await cache.read(providers[1])).expiresAt, pair.expiresAt);
  assert.equal(await make(providers.slice(3)).read(providers[1]), null);
  assert.equal(await cache.write(providers[10], { ...pair, keySet: 'a'.repeat(32768) }), null);
  time = 200;
  assert.equal(await cache.read(providers[1]), null);
  assert.equal(await cache.remove(providers[1].id), true);
  assert.deepEqual(JSON.parse(storage.getItem(IDENTITY_DISCOVERY_KEY)).entries, []);
});

test('overlapping writes retain distinct issuers, and a mixed remove cannot tear the cache', async () => {
  for (const count of [4, 8, 16]) {
    for (let round = 0; round < 20; round++) {
      const storage = memoryStorage();
      const table = createLockTable();
      const caches = providers.slice(0, count).map(({ id }) =>
        createIdentityDiscoveryCache({ storage, vault: { active: false, protected: false }, providers,
          locks: table.page(id), vaultAdapter, now: () => 100 }));
      const activeProviders = providers.slice(0, count);
      const results = await Promise.all(activeProviders.map((provider, i) => caches[i].write(provider, pair)));
      assert.ok(results.every(result => result === true));
      const entries = JSON.parse(storage.getItem(IDENTITY_DISCOVERY_KEY)).entries;
      assert.equal(entries.length, Math.min(count, 8));
      assert.equal(new Set(entries.map(entry => entry.id)).size, entries.length);
      const removed = entries[0].id;
      const [old, deleted] = await Promise.all([caches[0].read(providers.find(p => p.id === removed)), caches[1].remove(removed)]);
      assert.ok(old === null || old.id === removed);
      assert.equal(deleted, true);
      assert.equal(await caches[0].read(providers.find(p => p.id === removed)), null);
    }
  }
});
