// Real process death around a durable identity append. The vault, verifier and link store
// run unchanged. Scratch files model atomic IndexedDB writes; the socket models Web Locks.
// The next writer must acquire the lock, keep preexisting data, and retry without duplicates.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createMemoryLocks } from '../chat/characters/character-store.mjs';
import { IDENTITY_LINKS_KEY } from '../chat/connections/link-store.mjs';
import { createVault } from '../chat/vault/vault.mjs';
import { createAppStorage, memoryStorage, VAULT_MARKER } from '../chat/vault/vault-store.mjs';
import { createFixtureIdentityLinkStore, fixtureLinkTime } from './helpers/fixture-identity-links.mjs';
import { brokerLocks, fileAdapter, startBroker } from './helpers/vault-transition-rig.mjs';
import { providedLease } from './helpers/web-locks-fake.mjs';

const file = fileURLToPath(import.meta.url);
const passphrase = 'synthetic identity crash test';
const candidate = subject => ({ issuer: 'fixture', subject, linkedAt: fixtureLinkTime, via: 'handoff' });

async function open(adapter, create = false) {
  const vault = createVault({ adapter });
  const session = create ? await vault.create(passphrase, { iterations: 1000 }) : await vault.unlock(passphrase);
  const raw = memoryStorage({ [VAULT_MARKER]: '1' });
  const app = createAppStorage({ realLocal: raw, realSession: memoryStorage() });
  app.attach(session, { writer: true, lease: providedLease(), adapter });
  const store = createFixtureIdentityLinkStore({
    storage: app.local, vault: app, vaultAdapter: adapter,
    locks: createMemoryLocks(), coordination: null, newId: () => create ? 'prior-link' : 'next-link'
  });
  return { session, raw, store };
}

const [, , actor, folder, cut] = process.argv;
if (actor === 'identity-crash-writer') {
  const stopAtCut = () => {
    fs.writeSync(1, 'durability cut reached\n');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000);
    throw new Error('worker was not stopped');
  };
  const adapter = fileAdapter(path.join(folder, 'vault'), { [cut]: stopAtCut });
  await brokerLocks(path.join(folder, 'lock.sock')).request('vault-owner', async () => {
    const { store } = await open(adapter);
    await store.add(candidate('next'));
    assert.fail('write returned before the crash');
  });
} else {
  for (const cut of ['before', 'after']) {
    test(`identity SIGKILL ${cut} durable append: next writer recovers exactly once over 20 rounds`, {
      timeout: 120000
    }, async () => {
      for (let round = 0; round < 20; round++) {
        const scratch = fs.mkdtempSync(path.join(process.env.PLC_TEST_SCRATCH || os.tmpdir(), 'plc-id-kill-'));
        const socket = path.join(scratch, 'lock.sock');
        const adapter = fileAdapter(path.join(scratch, 'vault'));
        const broker = await startBroker(socket);
        let child, exited;
        try {
          const initial = await open(adapter, true);
          await initial.session.append({ scope: 'dek', event: { t: 'kv.set', k: 'l/plc.prefs.v1', v: 'unrelated encrypted state' } });
          assert.equal((await initial.store.add(candidate('prior'))).ok, true);
          initial.session.lock();
          const priorHeader = await adapter.readHeader();
          const priorRows = await adapter.readLog();

          child = spawn(process.execPath, [file, 'identity-crash-writer', scratch, cut], {
            stdio: ['ignore', 'pipe', 'inherit']
          });
          exited = once(child, 'exit');
          const [marker] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(8000) });
          assert.match(marker.toString(), /durability cut reached/);
          assert.equal(broker.holderPid(), child.pid);

          const survivingWriter = brokerLocks(socket).request('vault-owner', async () => {
            const rows = await adapter.readLog();
            assert.deepEqual(rows.slice(0, priorRows.length), priorRows);
            assert.equal(rows.length, priorRows.length + Number(cut === 'after'));
            const recovered = await open(adapter);
            const loaded = await recovered.store.read();
            assert.deepEqual(loaded.links.map(link => link.subject).sort(),
              cut === 'after' ? ['next', 'prior'] : ['prior']);
            assert.equal(recovered.raw.getItem(IDENTITY_LINKS_KEY), null);
            assert.equal(recovered.session.state.kv.get('l/plc.prefs.v1'), 'unrelated encrypted state');
            assert.equal((await recovered.store.add(candidate('next'))).ok, true);
            recovered.session.lock();

            const final = await open(adapter);
            assert.deepEqual((await final.store.read()).links.map(link => link.subject).sort(), ['next', 'prior']);
            assert.equal(final.raw.getItem(IDENTITY_LINKS_KEY), null);
            assert.deepEqual(await adapter.readHeader(), priorHeader);
            final.session.lock();
          });
          assert.equal(child.kill('SIGKILL'), true);
          assert.deepEqual(await exited, [null, 'SIGKILL']);
          await survivingWriter;
          assert.ok(broker.events.some(event => event.kind === 'free' &&
            event.pid === child.pid && event.cause === 'disconnect'));
        } finally {
          if (child && child.exitCode === null && child.signalCode === null) {
            child.kill('SIGKILL');
            await exited;
          }
          await broker.close();
          fs.rmSync(scratch, { recursive: true, force: true });
        }
      }
    });
  }
}
