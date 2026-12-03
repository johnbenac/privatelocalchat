// T540: abrupt death around the shipped character writer's actual encrypted append.
// An atomic file adapter supplies browser-like durability, and the lease is a stand-in.
// The encrypted engine, character receipt scope, and process death are real.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { deserialize, serialize } from 'node:v8';
import { createCharacterStore, createMemoryLocks } from '../chat/characters/character-store.mjs';
import { createCharacterWriteScope } from '../chat/characters/write-scope.mjs';
import { createAppStorage, memoryStorage, withWriteMode } from '../chat/vault/vault-store.mjs';
import { createVault } from '../chat/vault/vault.mjs';

const KEY = 'plc.characters.v1';
const PASSPHRASE = 'synthetic T540';
const bundle = readFileSync(new URL('./fixtures/characters/examples/minimal.bundle.json', import.meta.url), 'utf8');

function fileAdapter(path, { beforeAppend = async () => {}, afterAppend = async () => {} } = {}) {
  const read = () => deserialize(readFileSync(path));
  const write = (state) => {
    const stage = path + '.new';
    writeFileSync(stage, serialize(state), { flush: true });
    renameSync(stage, path);
  };
  const guard = (options) => {
    if (options?.guard && !options.guard()) throw new Error('expired test lease');
  };
  return {
    async readHeader() { return read().header; },
    async readLog() { return read().log; },
    async writeHeader(header, options) {
      guard(options);
      write({ ...read(), header });
    },
    async append(record, options) {
      await beforeAppend();
      guard(options);
      const state = read();
      assert.ok(state.log.every((row) => row.seq < record.seq), 'append sequence is fresh');
      write({ ...state, log: [...state.log, record] });
      await afterAppend();
    },
  };
}

async function writeCharacter(path, cut) {
  let admissionId;
  async function stopAt(point) {
    if (cut !== point) return;
    process.send({ point, admissionId });
    await new Promise(() => {});
  }
  // Keep IPC open while the writer is held so the operating system, not a normal
  // promise/adapter rejection, ends the unacknowledged operation.
  process.on('message', () => {});
  const adapter = fileAdapter(path, {
    beforeAppend: () => stopAt('before-append'),
    afterAppend: () => stopAt('after-append'),
  });
  const session = await createVault({ adapter }).unlock(PASSPHRASE);
  const realLocal = memoryStorage({});
  const storage = createAppStorage({ realLocal, realSession: memoryStorage({}) });
  const lease = { supported: true, owned: true, release: async () => false };
  storage.attach(session, { writer: true, lease, adapter });
  const runWriteScope = createCharacterWriteScope({
    storage: storage.local, vault: storage, key: KEY, withWriteMode,
  });
  const store = createCharacterStore({
    storage: storage.local, key: KEY, locks: createMemoryLocks(), runWriteScope,
  });
  const prepared = await store.prepare({ text: bundle });
  assert.equal(prepared.ok, true, JSON.stringify(prepared));
  admissionId = prepared.preparation.admissionId;
  const result = await store.commit(prepared.preparation);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(realLocal.getItem(KEY), null, 'no plaintext fallback writes');
  session.lock();
  process.send({ point: 'acknowledged', status: result.status, admissionId }, () => process.disconnect());
}

async function round(root, cut, index) {
  const path = join(root, cut + '-' + index);
  writeFileSync(path, serialize({ header: null, log: [] }));
  const adapter = fileAdapter(path);
  (await createVault({ adapter }).create(PASSPHRASE, { iterations: 1000 })).lock();
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), path, cut],
    { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  const received = [];
  let diagnostic = '';
  child.stderr.on('data', (chunk) => { diagnostic += chunk; });
  const exit = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  const barrier = new Promise((resolve) => child.once('message', resolve));
  let timer;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('writer timed out: ' + diagnostic)), 10_000);
    });
    child.on('message', (event) => received.push(event));
    const event = await Promise.race([barrier, deadline, exit.then(() => null)]);
    assert.ok(event, 'writer exited before the append barrier: ' + diagnostic);
    const killed = cut !== 'control';
    assert.equal(event.point, killed ? cut : 'acknowledged');
    if (killed) child.kill('SIGKILL');
    assert.deepEqual(await Promise.race([exit, deadline]), killed
      ? { code: null, signal: 'SIGKILL' } : { code: 0, signal: null });
    assert.deepEqual(received.map(({ point }) => point), [event.point]);
    if (!killed) assert.equal(event.status, 'admitted');
    const cold = await createVault({ adapter }).unlock(PASSPHRASE);
    const raw = cold.state.kv.get('l/' + KEY);
    const expected = cut === 'before-append' ? 0 : 1;
    assert.equal((await adapter.readLog()).length, expected, 'zero or one complete encrypted append');
    assert.deepEqual(cold.damaged, []);
    if (expected) {
      const state = JSON.parse(raw);
      assert.equal(state.revision, 1);
      assert.equal(state.records.length, 1);
      assert.deepEqual(state.records[0].admissions, [event.admissionId]);
      assert.equal(state.records[0].preview.name, 'Pip');
      assert.ok(!readFileSync(path).includes(Buffer.from(raw)), 'raw character value stays encrypted');
    } else {
      assert.equal(raw, undefined);
    }
    cold.lock();
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exit;
  }
}

const [, , path, cut] = process.argv;
if (path && cut) {
  await writeCharacter(path, cut);
} else {
  test('sealed character write survives 20 process deaths at each encrypted append boundary',
    { timeout: 180_000, skip: process.platform === 'win32' }, async () => {
      const root = mkdtempSync(join(tmpdir(), 'plc-character-sealed-crash-'));
      try {
        await round(root, 'control', 0);
        for (const cut of ['before-append', 'after-append']) {
          for (let i = 0; i < 20; i++) await round(root, cut, i);
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
}
