import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { openRoomStore } from '../scripts/private-room/storage.mjs';

const storeUrl = new URL('../scripts/private-room/storage.mjs', import.meta.url).href;

test('room epochs fence stale writers and preserve one original after physical process loss', async () => {
  const scratch = process.env.PLC_ROOM_TEST_SCRATCH || fileURLToPath(new URL('../work/', import.meta.url));
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(join(scratch, 'scratch-t823-store-'));
  try {
    for (let round = 0; round < 20; round++) {
      const file = join(dir, String(round));
      const owner = openRoomStore(file);
      owner.claim(JSON.stringify({ room: 'test-room' }), '{}');
      const worker = spawn(process.execPath, ['--input-type=module', '--eval', `
        import { openRoomStore } from '${storeUrl}';
        const store = openRoomStore(process.argv[1]);
        store.claim(JSON.stringify({ room: 'test-room' }), '{}');
        store.start('a','same-id','same-body','pending',{ id:'event-1', who:'a', label:'A', source:'human', audience:['a'], text:'synthetic', at:'2026-12-02T00:00:00Z' });
        process.stdout.write('committed\\n');
        setInterval(() => {}, 1000);
      `, file], { stdio: ['ignore', 'pipe', 'inherit'] });
      const exit = once(worker, 'exit');
      try {
        const message = await Promise.race([once(worker.stdout, 'data'), exit]);
        assert.equal(String(message[0]), 'committed\n');
        assert.equal(owner.current(), false);
        assert.throws(() => owner.start('a', 'stale', 'candidate', 'recorded', { id: 'stale' }), /newer host/);
      } finally {
        worker.kill('SIGKILL');
        await exit;
        owner.close();
      }
      const recovered = openRoomStore(file);
      recovered.claim(JSON.stringify({ room: 'test-room' }), '{}');
      assert.deepEqual({ ...recovered.operation('a', 'same-id') }, { fingerprint: 'same-body', state: 'uncertain' });
      assert.equal(recovered.start('a', 'same-id', 'same-body', 'recorded', { id: 'duplicate' }), false);
      assert.equal(recovered.events().length, 1);
      assert.deepEqual(recovered.events()[0].audience, ['a']);
      recovered.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
