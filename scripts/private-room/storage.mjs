import { chmodSync, closeSync, openSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { addParticipant, emptyLedger, openExternalEncounter, recordEvent } from '../../chat/encounters/records.mjs';

export function openRoomStore(file) {
  if (!file || file === ':memory:') throw new Error('Choose a durable private room database.');
  closeSync(openSync(file, 'a', 0o600));
  chmodSync(file, 0o600);
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS room (slot INTEGER PRIMARY KEY CHECK(slot=1), profile TEXT, issuer TEXT, epoch INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS grants (id TEXT PRIMARY KEY, token TEXT UNIQUE NOT NULL, label TEXT NOT NULL, revoked TEXT);
    CREATE TABLE IF NOT EXISTS operations (member TEXT NOT NULL, id TEXT NOT NULL, fingerprint TEXT NOT NULL, state TEXT NOT NULL, PRIMARY KEY(member,id));
    CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, body TEXT NOT NULL);
  `);
  const query = (sql, ...values) => db.prepare(sql).get(...values);
  const list = (sql, ...values) => db.prepare(sql).all(...values);
  const run = (sql, ...values) => db.prepare(sql).run(...values);
  let epoch, encounter;
  const getRoom = () => query('SELECT * FROM room WHERE slot=1');
  const current = () => getRoom()?.epoch === epoch;
  function transaction(fn, startup = false) {
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!startup && !current()) throw new Error('A newer host owns this room.');
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function addEvent(event) {
    const time = Date.parse(event.at);
    const ledger = emptyLedger();
    const opened = openExternalEncounter(ledger, encounter, time);
    if (!opened.ok) throw new Error(opened.code);
    opened.encounter.seq = query('SELECT COALESCE(MAX(seq),0) AS last FROM events').last;
    const participants = new Map(list('SELECT id,label FROM grants').map(row => [row.id, row.label]));
    for (const id of new Set([event.who, ...event.audience])) {
      const added = addParticipant(ledger, { encounter: opened.encounter.id }, {
        id, name: participants.get(id) ?? event.label,
        kind: participants.has(id) ? 'human' : 'agent', standing: 'asserted',
      }, time);
      if (!added.ok) throw new Error(added.code);
    }
    for (const id of event.derivedFrom ?? []) {
      const row = query('SELECT body FROM events WHERE id=?', id);
      if (row) ledger.events[id] = JSON.parse(row.body).record;
    }
    const result = recordEvent(ledger, {
      id: event.id, encounter: opened.encounter.id, speaker: event.who, audience: event.audience,
      expression: event.source === 'human' ? 'person' : 'model', modality: 'text',
      text: event.text, authority: 'none', derivedFrom: event.derivedFrom, runtime: event.runtime,
      occurrence: { source: 'plc:direct-room', id: event.id },
    }, time);
    if (!result.ok) throw new Error(result.code);
    const { label, requestId, source, at } = event;
    run('INSERT INTO events (id,body) VALUES (?,?)', event.id,
      JSON.stringify({ label, requestId, source, at, record: result.event }));
  }
  return {
    current, close: () => db.close(),
    claim(profile, issuer) {
      return transaction(() => {
        const existing = getRoom();
        encounter = JSON.parse(profile).room;
        if (existing && existing.profile !== profile) throw new Error('Room profile changed for this database.');
        run('INSERT INTO room VALUES (1,?,?,1) ON CONFLICT(slot) DO UPDATE SET epoch=epoch+1', profile, issuer);
        const room = getRoom();
        epoch = room.epoch;
        run("UPDATE operations SET state='uncertain' WHERE state='pending'");
        return JSON.parse(room.issuer);
      }, true);
    },
    addGrant: (id, token, label) => transaction(() => {
      if (query('SELECT COUNT(*) AS total FROM grants WHERE revoked IS NULL').total >= 64) {
        throw new Error('The room already has the maximum number of participants.');
      }
      run('INSERT INTO grants VALUES (?,?,?,NULL)', id, token, label);
    }),
    revoke: (id, value) => transaction(() => run('UPDATE grants SET revoked=? WHERE id=? AND revoked IS NULL', JSON.stringify(value), id)),
    lookup: id => query('SELECT id,label,revoked FROM grants WHERE id=?', id),
    token: digest => query('SELECT id FROM grants WHERE token=? AND revoked IS NULL', digest)?.id,
    members: () => list('SELECT id,label FROM grants WHERE revoked IS NULL ORDER BY id'),
    revocations: () => list('SELECT revoked FROM grants WHERE revoked IS NOT NULL').map(row => JSON.parse(row.revoked)),
    events: () => list('SELECT seq,body FROM events ORDER BY seq DESC LIMIT 16').reverse().map(row => {
      const { record, ...event } = JSON.parse(row.body);
      return { ...event, id: record.id, who: record.speaker, audience: record.audience.participants,
        text: record.content.text, seq: row.seq };
    }),
    operation: (member, id) => query('SELECT fingerprint,state FROM operations WHERE member=? AND id=?', member, id),
    start(member, id, fingerprint, state, event) {
      return transaction(() => {
        const result = run('INSERT OR IGNORE INTO operations VALUES (?,?,?,?)', member, id, fingerprint, state);
        if (result.changes) addEvent(event);
        return Boolean(result.changes);
      });
    },
    finish(member, id, state, event) {
      return transaction(() => {
        const result = run("UPDATE operations SET state=? WHERE member=? AND id=? AND state='pending'", state, member, id);
        if (result.changes && event) addEvent(event);
      });
    },
  };
}
