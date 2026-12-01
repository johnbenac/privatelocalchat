import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryLocks } from '../chat/characters/character-store.mjs';
import { createPresetStore } from '../chat/assistant/preset-store.mjs';
import { createCoordination, idbBackend, memoryBackend, sha256Hex } from '../chat/encounters/coordination.mjs';
import { createSingleKeyWriteScope } from '../chat/vault/single-key-write-scope.mjs';
import { createFakeIndexedDB } from './helpers/fake-indexeddb.mjs';
import { backing, tab, lockOnly } from './helpers/lagging-storage.mjs';

const key = 'plc.presets.v1';
const db = 'plc-presets-coord';
const record = (id) => ({ id, name: id, prompt: 'p' });
const add = (id) => (list) => ({ list: [...list, record(id)], result: id });
const coordinate = (storage, backend, freshMs = 400) => createCoordination({
  backend, freshMs, keys: [key], read: (k) => storage.getItem(k),
});
const makeStore = (storage, coordination, locks, { vault } = {}) => createPresetStore({
  storage, locks, key, runWriteScope: createSingleKeyWriteScope({ storage, key, coordination, vault, feature: 'plc-presets' }),
});

async function race(tabs, repeat, control) {
  const shared = backing();
  const idb = createFakeIndexedDB();
  const locks = createMemoryLocks();
  const makeTab = () => tab(shared, () => 6 + repeat % 5);
  const writers = Array.from({ length: tabs }, (_, i) => {
    const storage = makeTab();
    return { id: 'preset-' + i, store: makeStore(storage,
      control ? lockOnly() : coordinate(storage, idbBackend(idb, { name: db })), locks) };
  });
  // Every actor queues against the same lock. Each callback records the complete view
  // on which its decision was made; later successful writes must retain the earlier ids.
  const views = [];
  const out = await Promise.all(writers.map(({ id, store }) => store.mutate((list) => {
    views.push(list.map((item) => item.id));
    return add(id)(list);
  })));
  const raw = shared.map.get(key);
  return { out, views, raw, stored: JSON.parse(raw), writers, coordination: await idbBackend(idb, { name: db }).get() };
}

for (const tabs of [4, 8, 16]) {
  test(`${tabs} preset tabs × 20 races preserve all confirmed saves with ordered, whole views`, { timeout: 30000 }, async () => {
    for (let repeat = 0; repeat < 20; repeat++) {
      const { out, views, raw, stored, writers, coordination } = await race(tabs, repeat, false);
      const intended = writers.map(({ id }) => id);
      const tag = `${tabs} tabs, round ${repeat}`;
      assert.deepEqual(out.map(({ ok, result }) => [ok, result]), intended.map((id) => [true, id]), tag);
      assert.deepEqual(views, intended.map((_, i) => intended.slice(0, i)), tag + ': no torn, duplicated, or stale decided view');
      assert.deepEqual(stored, intended.map(record), tag + ': all acknowledged saves survive exactly once');
      assert.equal(coordination.state, 'stable', tag + ': no interrupted operation');
      assert.equal(coordination.keys[key], await sha256Hex(raw), tag + ': the durability record acknowledges the exact final text');
    }
  });
}
test('losing control: same Web Lock without proof loses confirmed saves at each actor count', { timeout: 30000 }, async (t) => {
  for (const tabs of [4, 8, 16]) {
    let lost = 0;
    for (let repeat = 0; repeat < 20; repeat++) {
      const { out, stored } = await race(tabs, repeat, true);
      assert.equal(out.filter(({ ok }) => ok).length, tabs, 'the old path confirms the overwrites');
      if (stored.length < tabs) lost++;
    }
    const detail = `${tabs} tabs: the old path lost confirmed saves in ${lost} of 20 rounds`;
    assert.ok(lost > 0, detail);
    t.diagnostic(detail);
  }
});

test('a tab that stays stale after a confirmed save cannot run its change or overwrite it', async () => {
  const shared = backing();
  const backend = memoryBackend();
  const locks = createMemoryLocks();
  const fresh = tab(shared, () => 0);
  const stale = tab(shared, () => Infinity);
  assert.equal(await stale.getItem(key), null);
  const winner = makeStore(fresh, coordinate(fresh, backend), locks);
  assert.equal((await winner.mutate(add('confirmed'))).ok, true);
  const lagging = makeStore(stale, coordinate(stale, backend, 0), locks);
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await lagging.mutate(() => assert.fail('the stale tab decided a change'));
    assert.equal(result.code, 'not-fresh');
  }
  assert.deepEqual(JSON.parse(shared.map.get(key)), [record('confirmed')]);
});

test('an unavailable proof starts no preset change and names the lasting refusal', async () => {
  const shared = backing();
  const storage = tab(shared, () => 0);
  const backend = memoryBackend();
  backend.failing.get = true;
  const store = makeStore(storage, coordinate(storage, backend), createMemoryLocks());
  const result = await store.mutate(() => assert.fail('decided a change without proof'));
  assert.equal(result.code, 'no-freshness');
  assert.equal(result.message, 'The preset wasn’t saved. The app couldn’t verify which preset data is current.');
  assert.equal(shared.version, 0);
});

test('a lost stable acknowledgement never reports success and the next writer settles it', async () => {
  const shared = backing();
  const first = tab(shared, () => 0);
  const next = tab(shared, () => 0);
  const backend = memoryBackend();
  const locks = createMemoryLocks();
  const broken = coordinate(first, backend);
  broken.ack = async () => ({ ok: false, code: 'coordination-unavailable' });
  const ambiguous = await makeStore(first, broken, locks).mutate(add('first'));
  assert.equal(ambiguous.code, 'changed');
  assert.equal(backend.peek().state, 'open');
  assert.equal((await makeStore(next, coordinate(next, backend), locks).mutate(add('next'))).ok, true);
  assert.deepEqual(JSON.parse(shared.map.get(key)), ['first', 'next'].map(record));
  assert.equal(backend.peek().state, 'stable');
});

test('vault activation during a plain save prevents the raw write', async () => {
  const shared = backing();
  const storage = tab(shared, () => 0);
  const vault = { active: false, readOnly: false, exclusive: true };
  const coordination = coordinate(storage, memoryBackend());
  const beforeWrite = coordination.beforeWrite;
  coordination.beforeWrite = async (phase) => {
    const result = await beforeWrite(phase);
    vault.active = true;
    return result;
  };
  const result = await makeStore(storage, coordination, createMemoryLocks(), { vault }).mutate(add('plain'));
  assert.equal(result.code, 'read-only');
  assert.equal(shared.version, 0);
});

test('encrypted preset changes retain the vault mirror, snapshot and durable log, and clear stale plain proof', async (t) => {
  const { realKvBackend } = await import('./helpers/character-write-scope.mjs');
  const vault = await realKvBackend();
  const idb = createFakeIndexedDB();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: idb });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'indexedDB', descriptor);
    else delete globalThis.indexedDB;
  });

  const plain = tab(backing(), () => 0);
  plain.setItem(key, JSON.stringify([record('old-plain')]));
  const backend = idbBackend(idb, { name: db });
  assert.equal((await coordinate(plain, backend).acquire()).ok, true);
  assert.notEqual(await backend.get(), null);

  const store = createPresetStore({ storage: vault.app.local, key, locks: createMemoryLocks(), vault: vault.app });
  assert.equal((await store.mutate(add('encrypted'))).ok, true);
  const expected = JSON.stringify([record('encrypted')]);
  assert.equal(vault.app.snapshot().local[key], expected);
  assert.deepEqual(store.read().list, [record('encrypted')]);
  assert.equal(await backend.get(), null);
  await vault.app.flush();
  assert.equal(await vault.coldRaw(key), expected);
  vault.lease.owned = false;
  assert.equal((await store.mutate(add('refused'))).code, 'read-only');
  assert.equal(await vault.coldRaw(key), expected);
});

test('a refused write-ahead step stores no preset and lets the next tab finish', async () => {
  const shared = backing();
  const first = tab(shared, () => 0);
  const next = tab(shared, () => 0);
  const backend = memoryBackend();
  const locks = createMemoryLocks();
  const coordination = coordinate(first, backend);
  coordination.beforeWrite = async () => ({ ok: false, code: 'coordination-unavailable' });
  assert.equal((await makeStore(first, coordination, locks).mutate(add('refused'))).code, 'no-freshness');
  assert.equal(shared.version, 0);
  assert.equal((await makeStore(next, coordinate(next, backend), locks).mutate(add('next'))).ok, true);
  assert.deepEqual(JSON.parse(shared.map.get(key)), [record('next')]);
});

test('the production plain store has no lock-only fallback when IndexedDB cannot be used', async () => {
  const shared = backing();
  const storage = tab(shared, () => 0);
  const store = createPresetStore({ storage, key, locks: createMemoryLocks() });
  assert.equal((await store.mutate(add('refused'))).code, 'no-freshness');
  assert.equal(shared.version, 0);
  assert.deepEqual(store.read().list, []);
});

test('a vault attach and detach during write-ahead invalidates the plain epoch even when plain mode returns', async () => {
  const shared = backing();
  const storage = tab(shared, () => 0);
  const vault = { active: false, readOnly: false, exclusive: true, epoch: 1 };
  const coordination = coordinate(storage, memoryBackend());
  const beforeWrite = coordination.beforeWrite;
  coordination.beforeWrite = async (phase) => {
    const result = await beforeWrite(phase);
    vault.active = true;
    vault.epoch++;
    vault.active = false;
    vault.epoch++;
    return result;
  };
  const result = await makeStore(storage, coordination, createMemoryLocks(), { vault }).mutate(add('invalidated'));
  assert.equal(result.code, 'read-only');
  assert.equal(shared.version, 0);
});

test('a durable plain write whose vault epoch changes during acknowledgement is unconfirmed', async () => {
  const shared = backing();
  const storage = tab(shared, () => 0);
  const vault = { active: false, readOnly: false, exclusive: true, epoch: 1 };
  const coordination = coordinate(storage, memoryBackend());
  const acknowledge = coordination.ack;
  coordination.ack = async (phase) => {
    const result = await acknowledge(phase);
    vault.epoch += 2;
    return result;
  };
  const outcome = await makeStore(storage, coordination, createMemoryLocks(), { vault }).mutate(add('durable'));
  assert.equal(outcome.code, 'changed');
  assert.deepEqual(JSON.parse(shared.map.get(key)), [record('durable')]);
});

test('the preset caller checks authority again after a scope returns a committed receipt', async () => {
  const storage = tab(backing(), () => 0);
  const vault = { active: false, epoch: 1 };
  const runWriteScope = async (run) => run({
    readDurable: async () => ({ [key]: null }),
    putKV: async () => {
      vault.epoch += 2;
      return { status: 'committed' };
    },
  });
  const store = createPresetStore({ storage, key, locks: createMemoryLocks(), vault, runWriteScope });
  assert.equal((await store.mutate(add('unconfirmed'))).code, 'changed');
});

test('freshness refusals name the action and only offer retries when the proposal is retained', async () => {
  const storage = tab(backing(), () => 0);
  let code = 'stale-view';
  const runWriteScope = async (run) => run({
    async readDurable() { throw Object.assign(new Error('refused'), { code }); },
  });
  const store = createPresetStore({ storage, key, locks: createMemoryLocks(), runWriteScope });
  const cases = [
    ['save', false, 'The preset wasn’t saved.'],
    ['edit', true, 'Your changes weren’t saved.'],
    ['import', true, 'The preset wasn’t imported.'],
    ['remove', false, 'The preset wasn’t removed.'],
    ['restore', false, 'The presets weren’t restored.'],
  ];
  for (const [action, retry, outcome] of cases) {
    code = 'stale-view';
    const held = await store.mutate(add('refused'), { action, retry });
    assert.equal(held.message, outcome + ' This tab couldn’t check for the latest preset changes.' + (retry ? ' Try again in a few seconds.' : ''));
    code = 'coordination-unavailable';
    const unavailable = await store.mutate(add('refused'), { action, retry });
    assert.equal(unavailable.message, outcome + ' The app couldn’t verify which preset data is current.');
  }
});

test('the shared single-key scope fences its own epoch even with no caller guard', async () => {
  const shared = backing();
  const storage = tab(shared, () => 0);
  const vault = { active: false, epoch: 1 };
  const coordination = coordinate(storage, memoryBackend());
  const beforeWrite = coordination.beforeWrite;
  coordination.beforeWrite = async (phase) => {
    const widened = await beforeWrite(phase);
    vault.epoch += 2;
    return widened;
  };
  const scope = createSingleKeyWriteScope({ storage, key, vault, coordination, feature: 'plc-presets' });
  const result = await scope((mode) => mode.putKV(key, null, '[]'));
  assert.equal(result.reason, 'authority');
  assert.equal(shared.version, 0);
});

test('the shared single-key scope cannot return a committed receipt after its own epoch moved', async () => {
  const shared = backing();
  const storage = tab(shared, () => 0);
  const vault = { active: false, epoch: 1 };
  const coordination = coordinate(storage, memoryBackend());
  const acknowledge = coordination.ack;
  coordination.ack = async (phase) => {
    const result = await acknowledge(phase);
    vault.epoch += 2;
    return result;
  };
  const scope = createSingleKeyWriteScope({ storage, key, vault, coordination, feature: 'plc-presets' });
  const result = await scope((mode) => mode.putKV(key, null, '[]'));
  assert.equal(result.status, 'unknown');
  assert.equal(result.reason, 'authority');
  assert.equal(shared.map.get(key), '[]');
});
