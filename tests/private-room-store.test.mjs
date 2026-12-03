import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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
      recovered.addGrant('a', 'hash', 'A');
      recovered.markAdmitted('a');
      assert.deepEqual({ ...recovered.original('a', 'same-id').operation },
        { fingerprint: 'same-body', state: 'uncertain' });
      assert.equal(recovered.start('a', 'same-id', 'same-body', 'recorded', { id: 'duplicate' }), false);
      assert.equal(recovered.events().length, 1);
      assert.deepEqual(recovered.events()[0].audience, ['a']);
      recovered.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('replaced authority cannot read the current room snapshot or original outcomes', async () => {
  const scratch = fileURLToPath(new URL('../work/', import.meta.url));
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(join(scratch, 'scratch-t823-read-'));
  const original = openRoomStore(join(dir, 'room'));
  const latest = openRoomStore(join(dir, 'room'));
  try {
    const profile = JSON.stringify({ room: 'test-room' });
    original.claim(profile, '{}');
    original.addGrant('accepted', 'hash-first', 'Accepted');
    original.addGrant('issued', 'hash-second', 'Issued');
    assert.equal(original.snapshot('issued'), null);
    assert.equal(original.markAdmitted('accepted'), true);
    assert.deepEqual(original.snapshot('accepted').members.map(x => x.id), ['accepted']);
    const prepare = DatabaseSync.prototype.prepare;
    let switched = false;
    DatabaseSync.prototype.prepare = function (sql) {
      if (!switched && sql.startsWith('SELECT id FROM grants WHERE id=?')) {
        switched = true;
        latest.claim(profile, '{}');
        latest.start('accepted', 'original-id', 'body-digest', 'recorded', {
          id: 'new-event', who: 'accepted', label: 'Accepted', source: 'human',
          audience: ['accepted'], text: 'New epoch event', at: '2026-12-02T00:00:00Z',
        });
      }
      return prepare.call(this, sql);
    };
    try {
      assert.equal(original.snapshot('accepted').events.length, 0);
      assert.equal(switched, true);
    } finally {
      DatabaseSync.prototype.prepare = prepare;
    }
    assert.equal(original.snapshot('accepted'), null);
    assert.equal(original.original('accepted', 'original-id'), null);
    assert.equal(latest.snapshot('accepted').events[0].id, 'new-event');
    assert.equal(latest.original('accepted', 'original-id').operation.state, 'recorded');
    latest.revoke('accepted', {});
    assert.equal(latest.snapshot('accepted'), null);
  } finally {
    original.close();
    latest.close();
    await rm(dir, { force: true, recursive: true });
  }
});
