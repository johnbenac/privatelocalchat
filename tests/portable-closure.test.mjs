import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPortableClosure, readPortableClosure } from '../chat/transfer/portable-closure.mjs';

const fixture = () => ({
  characters: { format: 1, records: [{ id: 'character-1', data: { revision: 2 } }] },
  encounters: { format: 1, records: [{ id: 'encounter-1', data: { title: 'Example' } }] },
});

test('portable closure round trips as detached data', () => {
  const stores = fixture();
  const closure = buildPortableClosure(stores);
  const saved = JSON.stringify(closure);
  stores.characters.records[0].data.revision = 3;
  const firstRead = readPortableClosure(closure);
  firstRead.encounters.records.length = 0;
  assert.deepEqual(readPortableClosure(JSON.parse(saved)), fixture());
  assert.equal(JSON.stringify(closure), saved);
});

test('portable closure refuses changed, missing, or unexpected records', () => {
  const updated = buildPortableClosure(fixture());
  updated.stores.characters.records[0].data.revision = 4;
  assert.throws(() => readPortableClosure(updated), /differ/);
  const missing = buildPortableClosure(fixture());
  delete missing.stores.encounters;
  assert.throws(() => readPortableClosure(missing), /differ/);
  const extra = buildPortableClosure(fixture());
  extra.stores.sessions = extra.stores.characters;
  assert.throws(() => readPortableClosure(extra), /Unsupported portable store/);
});

test('portable closure rejects duplicate IDs and unsupported versions', () => {
  const duplicate = fixture();
  duplicate.characters.records.push(duplicate.characters.records[0]);
  assert.throws(() => buildPortableClosure(duplicate), /duplicate/);
  const future = buildPortableClosure(fixture());
  future.format = 'plc-portable-closure/2';
  assert.throws(() => readPortableClosure(future), /Unsupported portable closure/);
});

test('portable thread restore uses identities independently of equal text', async () => {
  const { portableThread, planPortableThreads } = await import('../chat/transfer/portable-threads.mjs');
  const thread = { id: 'one', mind: { url: 'https://example.invalid' }, messages: [
    { id: 'm', role: 'assistant', content: 'Hello', runtime: { grant: 'ignored' } },
  ] };
  const projected = portableThread(thread);
  assert.equal(projected.mind, undefined);
  assert.equal(projected.messages[0].runtime, undefined);
  assert.deepEqual(planPortableThreads([projected], [thread]).unchanged, ['one']);
  const match = planPortableThreads([projected], [{ ...thread, id: 'two' }]);
  assert.equal(match.added[0].id, 'two');
  assert.throws(() => planPortableThreads([projected], [{ ...thread, title: 'Changed' }]), /different conversation/);
  const copy = planPortableThreads([projected], [thread], { copy: true, makeId: () => 'new' });
  assert.equal(copy.ids.get('one'), 'new');
  assert.equal(copy.added[0].messages[0].id, 'm');
});

test('rich backup binds transcripts to its versioned closure', async () => {
  const { buildRichBackup, readRichBackup } = await import('../chat/transfer/portable-backup.mjs');
  const legacy = { format: 'plc-backup/1', threads: [
    { id: 'kept', messages: [], mind: { token: 'absent' } },
    { id: 'temporary', messages: [], temporary: true },
  ] };
  const rich = buildRichBackup(legacy, { characters: [{ individualId: 'character-1' }], encounters: {
    events: { one: { thread: 'kept' } },
  } });
  const restored = readRichBackup(JSON.parse(JSON.stringify(rich)));
  assert.equal(rich.format, 'plc-backup/2');
  assert.equal(legacy.format, 'plc-backup/1');
  assert.deepEqual(restored.threads.map(thread => thread.id), ['kept']);
  assert.deepEqual(restored.characters, [{ individualId: 'character-1' }]);
  assert.equal(JSON.stringify(rich).includes('absent'), false);
  assert.equal(restored.encounters.events.one.thread, 'kept');
});
