import assert from 'node:assert/strict';
import test from 'node:test';
import { createCoordination, idbBackend } from '../chat/encounters/coordination.mjs';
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
