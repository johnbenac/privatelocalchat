import assert from 'node:assert/strict';
import test from 'node:test';
import { createCoordination, idbBackend, sha256Hex } from '../chat/encounters/coordination.mjs';
import { createFakeIndexedDB } from './helpers/fake-indexeddb.mjs';

const dbName = 'plc-encounters-coord';
const keys = ['chatThreads', 'plc.encounters.v1'];

test('missing main after first use refuses parallel writers in twenty rounds', async () => {
  for (let round = 0; round < 20; round++) {
    const idb = createFakeIndexedDB();
    const newActor = () => createCoordination({ backend: idbBackend(idb), keys, read: () => null });
    const start = Promise.withResolvers();
    const actors = Array.from({ length: 4 }, () => newActor());
    const motions = actors.map(async (actor) => {
      await start.promise;
      return await actor.acquire();
    });
    start.resolve();
    const claims = await Promise.all(motions);
    assert.equal(claims.filter(({ bootstrapped }) => bootstrapped).length, 1);
    assert.ok(claims.every(({ ok, code }) => ok || code === 'coordination-conflict'));
    const authority = idb.databases.get(dbName).stores.get('state');
    assert.equal(authority.get('used'), true);
    assert.equal(authority.get('main').gen, 1);
    authority.delete('main');

    const refused = await Promise.all(actors.map((actor) => actor.acquire()));
    assert.ok(refused.every(({ code }) => code === 'coordination-missing-main'));
    assert.equal(await idbBackend(idb).cas(null, { gen: 1 }), false);
    assert.deepEqual([...authority], [['used', true]]);
    await idbBackend(idb).clear();
    assert.equal(authority.size, 0);
    assert.equal((await newActor().acquire()).bootstrapped, true);
  }
});

test('pre-witness data remains readable and gains a witness on the next successful write', async () => {
  const idb = createFakeIndexedDB();
  const oldBackend = idbBackend(idb, { requireUseWitness: false });
  const actor = (backend) => createCoordination({ backend, keys, read: () => null });
  assert.equal((await actor(oldBackend).acquire()).bootstrapped, true);
  const authority = idb.databases.get(dbName).stores.get('state');
  assert.equal(authority.has('used'), false);
  const backend = idbBackend(idb);
  assert.equal((await actor(backend).acquire()).ok, true);
  const original = await backend.get();
  assert.equal(await backend.cas(original.gen, original, { guard: () => false }), false);
  assert.equal(authority.has('used'), false);
  assert.equal(await backend.cas(original.gen, { ...original, gen: 2 }), true);
  assert.equal(authority.get('used'), true);
});

test('a first-use read exception cannot pin absence or obstruct recovery in twenty rounds', async () => {
  for (let round = 0; round < 20; round++) {
    const idb = createFakeIndexedDB();
    const backend = idbBackend(idb);
    const expected = '[{"id":"existing"}]';
    const read = (key) => key === keys[0] ? expected : null;
    const bad = () => createCoordination({
      backend, keys,
      read(key) {
        if (key === keys[0]) throw Error('temporary storage read failure');
        return read(key);
      },
    });
    const good = createCoordination({ backend, keys, read });
    const failures = await Promise.all(Array.from({ length: 4 }, () => bad().acquire()));
    assert.ok(failures.every(({ code }) => code === 'coordination-unavailable'));
    assert.equal(await backend.get(), null);
    assert.deepEqual([...idb.databases.get(dbName).stores.get('state')], []);
    assert.equal((await good.acquire()).bootstrapped, true);
    const prior = await backend.get();
    assert.equal(prior.keys[keys[0]], await sha256Hex(expected));
    assert.equal((await bad().acquire()).code, 'coordination-unavailable');
    assert.deepEqual(await backend.get(), prior);
  }
});
