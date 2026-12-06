import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { buildRoomReport, transcriptFromRoomDb, TRANSCRIPT_FORMAT } from '../scripts/room-report-export.mjs';
import { readSelectedReport } from '../chat/encounters/selected-report-wire.mjs';

const transcript = () => ({
  format: TRANSCRIPT_FORMAT, room: 'room-1', system: 'plc:direct-room',
  participants: [
    { id: 'm:river', label: 'River', kind: 'human' }, { id: 'm:ash', label: 'Ash', kind: 'human' },
    { id: 'ada-resident', label: 'Ada', kind: 'agent', individualId: 'individual:ada' },
    { id: 'model-agent', label: 'Model Agent', kind: 'agent' },
  ],
  messages: [
    { id: 'm1', speaker: 'm:river', at: '2026-12-05T10:00:00Z', text: 'Is anyone there, Ada?', audience: 'room' },
    { id: 'm2', speaker: 'ada-resident', at: '2026-12-05T10:00:05Z', text: 'I am here, River.', audience: 'room' },
    { id: 'm3', speaker: 'm:ash', at: '2026-12-05T10:00:09Z', text: 'A private word to River.', audience: ['m:ash', 'm:river'] },
    { id: 'm4', speaker: 'model-agent', at: '2026-12-05T10:00:12Z', text: 'The model agent answers.', audience: 'room' },
  ],
});

test('the report is accepted by the selected-report reader with attribution intact', async () => {
  const result = await buildRoomReport(transcript(), { audience: 'ada-resident' });
  assert.equal(result.ok, true, JSON.stringify(result));
  const read = await readSelectedReport(result.bytes, { recipient: 'ada-resident' });
  assert.equal(read.ok, true);
  const { report } = read;
  assert.deepEqual(report.audience, ['ada-resident']);
  assert.equal(report.source.system, 'plc:direct-room');
  assert.equal(report.source.encounter, 'enc:room-1');
  assert.equal(report.integrity.algorithm, 'sha256');
  assert.deepEqual(report.events.map(event => [event.id, event.speaker, event.content.text, event.occ.id, event.occ.source]), [
    ['m1', 'm:river', 'Is anyone there, Ada?', 'm1', 'plc:direct-room'],
    ['m2', 'ada-resident', 'I am here, River.', 'm2', 'plc:direct-room'],
    ['m4', 'model-agent', 'The model agent answers.', 'm4', 'plc:direct-room'],
  ]);
  const people = Object.fromEntries(report.participants.map(p => [p.id, p]));
  assert.equal(people['ada-resident'].individualId, 'individual:ada');
  assert.equal(people['ada-resident'].kind, 'agent');
  assert.equal(people['m:river'].kind, 'human');
  assert.equal(report.events.find(event => event.id === 'm2').expression, 'external');
  assert.equal(report.events.find(event => event.id === 'm1').expression, 'person');
});

test('what the resident could not see is omitted, explicitly, and its words are not in the file', async () => {
  const result = await buildRoomReport(transcript(), { audience: 'ada-resident' });
  assert.deepEqual(result.omitted, [{ id: 'm3', reason: 'outside-audience' }]);
  assert.deepEqual(result.omissions, [{ reason: 'outside-audience', count: 1 }]);
  assert.equal(Buffer.from(result.bytes).toString().includes('A private word'), false);
});

test('unattributed lines are refused with the line', async () => {
  for (const change of [m => { m.messages[1].speaker = 'nobody'; }, m => { delete m.messages[0].speaker; },
    m => { m.messages[2].text = '  '; }, m => { m.participants[0].label = ''; }, m => { m.messages[0].audience = ['ghost']; },
    m => { m.messages[3].id = 'm1'; }]) {
    const value = transcript();
    change(value);
    const result = await buildRoomReport(value, { audience: 'ada-resident' });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'unattributed', JSON.stringify(result));
  }
});

test('the audience must be an agent that carries an individual id', async () => {
  for (const audience of ['model-agent', 'm:river', 'missing']) {
    assert.equal((await buildRoomReport(transcript(), { audience })).code, 'audience-not-individual');
  }
});

test('the same transcript gives the same bytes', async () => {
  const a = await buildRoomReport(transcript(), { audience: 'ada-resident' });
  const b = await buildRoomReport(transcript(), { audience: 'ada-resident' });
  assert.equal(Buffer.compare(Buffer.from(a.bytes), Buffer.from(b.bytes)), 0);
});

test('the command reads a room database as the direct room stores it and writes one file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-report-'));
  try {
    const file = join(dir, 'room.sqlite');
    const db = new DatabaseSync(file);
    db.exec(`CREATE TABLE room (slot INTEGER PRIMARY KEY, profile TEXT, issuer TEXT, epoch INTEGER);
      CREATE TABLE grants (id TEXT PRIMARY KEY, token TEXT, label TEXT, revoked TEXT, admitted INTEGER);
      CREATE TABLE events (seq INTEGER PRIMARY KEY, id TEXT UNIQUE, body TEXT)`);
    db.prepare('INSERT INTO room VALUES (1,?,?,1)').run(JSON.stringify({ room: 'room-db' }), '{}');
    db.prepare('INSERT INTO grants VALUES (?,?,?,NULL,1)').run('m:river', 't1', 'River');
    const put = (id, speaker, label, text, participants) => db.prepare('INSERT INTO events (id,body) VALUES (?,?)').run(id, JSON.stringify({
      label, at: '2026-12-05T10:00:00Z', record: { id, speaker, audience: { scope: 'list', participants }, content: { text } } }));
    put('e1', 'm:river', 'River', 'Hello Ada', ['m:river', 'ada-resident']);
    put('e2', 'ada-resident', 'Ada', 'Hello River', ['m:river', 'ada-resident']);
    db.close();
    assert.equal(transcriptFromRoomDb(file, {}).participants.find(p => p.id === 'ada-resident').individualId, undefined);
    const out = join(dir, 'report.json');
    const args = ['scripts/room-report-export.mjs', '--room-db', file, '--individual', 'ada-resident=individual:ada', '--audience', 'ada-resident', '--out', out];
    const printed = JSON.parse(execFileSync(process.execPath, args, { cwd: new URL('..', import.meta.url).pathname }));
    const bytes = readFileSync(out);
    assert.equal(printed.sha256, createHash('sha256').update(bytes).digest('hex'));
    assert.deepEqual(printed.included, ['e1', 'e2']);
    assert.equal((await readSelectedReport(bytes, { recipient: 'ada-resident' })).ok, true);
    writeFileSync(join(dir, 'bad.json'), '{}');
    assert.throws(() => execFileSync(process.execPath, ['scripts/room-report-export.mjs', join(dir, 'bad.json'), '--audience', 'x', '--out', join(dir, 'o.json')],
      { cwd: new URL('..', import.meta.url).pathname, stdio: 'pipe' }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
