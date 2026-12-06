// Publishes one room conversation as an ATTRIBUTED selected report (cosmoshot/selected-report/1, the file Sonalon's T821 reader takes).
// docs/ROOM-RESIDENT.md, "Publishing a room conversation". Node only; reads one file, writes one file; no network, no secrets.
//
//   node scripts/room-report-export.mjs <transcript.json> --audience <participantId> --out <report.json>
//   node scripts/room-report-export.mjs --room-db <room.sqlite> --individual <participantId>=<individualId> --audience <participantId> --out <report.json>
//
// Transcript (format "plc-room-transcript/1"):
//   { format, room: "<room or encounter id>", system?: "plc:direct-room", participants: [{ id, label, kind: "human"|"agent", individualId? }],
//     messages: [{ id, speaker, at, text, audience: "room" | [participantId...] }] }
// Nothing is guessed: a line with no known speaker, no label, no text or an unknown audience member is REFUSED (code `unattributed`, with the line).
// The audience of the report is one agent participant that carries an individualId (the resident). Lines the resident could not see stay out of
// the report and are counted as `outside-audience`. Originals stay distinct: every included event keeps its message id as the occurrence id.
// selected-report/1 has no wall-clock field: order is the transcript order (the event clock position); `at` stays in the transcript.
import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { addParticipant, emptyLedger, ensureEncounter, recordEvent } from '../chat/encounters/records.mjs';
import { exportSelectedReport } from '../chat/encounters/selected-report.mjs';
import { readSelectedReport } from '../chat/encounters/selected-report-wire.mjs';

export const TRANSCRIPT_FORMAT = 'plc-room-transcript/1';
const refuse = (code, detail) => ({ ok: false, code, ...(detail === undefined ? {} : { detail }) });
const text = value => typeof value === 'string' && value.trim().length > 0;

/** transcript -> { ok, bytes, report, included, omitted, omissions } | { ok:false, code, detail? } */
export async function buildRoomReport(transcript, { audience } = {}) {
  if (transcript?.format !== TRANSCRIPT_FORMAT) return refuse('format');
  if (!text(transcript.room) || !Array.isArray(transcript.participants) || !Array.isArray(transcript.messages)) return refuse('shape');
  const system = transcript.system ?? 'plc:direct-room';
  const ledger = emptyLedger();
  const opened = ensureEncounter(ledger, transcript.room);
  if (!opened.ok) return refuse(opened.code);
  const kinds = new Map();
  for (const [index, person] of transcript.participants.entries()) {
    if (!text(person?.id) || !text(person.label) || !['human', 'agent'].includes(person.kind)) return refuse('unattributed', { participant: index });
    const added = addParticipant(ledger, { encounter: opened.encounter.id },
      { id: person.id, name: person.label, kind: person.kind, individualId: person.individualId, standing: 'asserted' });
    if (!added.ok) return refuse(added.code, { participant: index });
    kinds.set(person.id, person);
  }
  const recipient = kinds.get(audience);
  if (!recipient || recipient.kind !== 'agent' || !text(recipient.individualId)) return refuse('audience-not-individual');
  const everyone = [...kinds.keys()];
  const ids = new Set();
  for (const [index, message] of transcript.messages.entries()) {
    const where = { line: index };
    if (!text(message?.id) || ids.has(message.id)) return refuse('unattributed', where);
    ids.add(message.id);
    const speaker = kinds.get(message.speaker);
    if (!speaker) return refuse('unattributed', where);
    if (!text(message.text)) return refuse('unattributed', where);
    const to = message.audience === 'room' ? everyone : message.audience;
    if (!Array.isArray(to) || !to.length || !to.every(id => kinds.has(id)) || !(message.audience === 'room' || to.includes(message.speaker))) return refuse('unattributed', where);
    const recorded = recordEvent(ledger, {
      id: message.id, encounter: opened.encounter.id, speaker: message.speaker,
      audience: { scope: 'list', participants: [...new Set(to)] },
      expression: speaker.kind === 'human' ? 'person' : speaker.individualId ? 'external' : 'model', modality: 'text',
      standing: 'recorded', text: message.text, outcome: 'complete', authority: 'none',
      occurrence: { source: system, id: message.id },
    });
    if (!recorded.ok) return refuse(recorded.code, where);
  }
  const exported = await exportSelectedReport(ledger, { encounterId: opened.encounter.id, recipientIds: [audience], system });
  if (!exported.ok) return exported;
  const read = await readSelectedReport(exported.bytes, { recipient: audience });
  if (!read.ok) return refuse(read.code);
  const included = read.report.events.map(event => event.id);
  const omitted = transcript.messages.filter(message => !included.includes(message.id)).map(message => ({ id: message.id,
    reason: message.audience !== 'room' && !message.audience.includes(audience) ? 'outside-audience' : 'not-included' }));
  return { ok: true, bytes: exported.bytes, report: read.report, included, omitted, omissions: exported.omissions };
}

/** The direct private room's durable store (scripts/private-room/storage.mjs), read only, as a transcript. */
export function transcriptFromRoomDb(file, individuals = {}) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const room = JSON.parse(db.prepare('SELECT profile FROM room WHERE slot=1').get().profile).room;
    const labels = new Map(db.prepare('SELECT id,label FROM grants').all().map(row => [row.id, row.label]));
    const members = db.prepare('SELECT id FROM grants WHERE revoked IS NULL AND admitted=1').all().map(row => row.id);
    const people = new Map();
    const messages = [];
    for (const row of db.prepare('SELECT body FROM events ORDER BY seq').all()) {
      const { label, record, at } = JSON.parse(row.body);
      if (!people.has(record.speaker)) {
        const human = labels.has(record.speaker);
        people.set(record.speaker, { id: record.speaker, label: human ? labels.get(record.speaker) : label, kind: human ? 'human' : 'agent',
          ...(individuals[record.speaker] ? { individualId: individuals[record.speaker] } : {}) });
      }
      messages.push({ id: record.id, speaker: record.speaker, at, text: record.content?.text,
        // The direct room stores a public line's audience as its human members only; its AI agents read the whole room, so a line seen by every
        // admitted member is "room" (agents included). A narrower list stays a list and leaves the agents out.
        audience: record.audience.scope === 'list' && !members.every(id => record.audience.participants.includes(id)) ? record.audience.participants : 'room' });
    }
    for (const message of messages) for (const id of Array.isArray(message.audience) ? message.audience : []) {
      if (!people.has(id) && labels.has(id)) people.set(id, { id, label: labels.get(id), kind: 'human' });
    }
    return { format: TRANSCRIPT_FORMAT, room, system: 'plc:direct-room', participants: [...people.values()], messages };
  } finally { db.close(); }
}

function parseArgs(argv) {
  const options = { individual: {} };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out') options.out = argv[++i];
    else if (arg === '--audience') options.audience = argv[++i];
    else if (arg === '--room-db') options.db = argv[++i];
    else if (arg === '--individual') { const [id, ...value] = String(argv[++i]).split('='); options.individual[id] = value.join('='); }
    else rest.push(arg);
  }
  options.input = rest[0];
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options.out || !options.audience || (!options.input && !options.db)) {
    console.error('usage: room-report-export.mjs <transcript.json> | --room-db <room.sqlite> [--individual <participantId>=<individualId>] --audience <participantId> --out <file>');
    process.exit(2);
  }
  let transcript;
  try {
    transcript = options.db ? transcriptFromRoomDb(options.db, options.individual) : JSON.parse(readFileSync(options.input, 'utf8'));
  } catch { console.error(JSON.stringify({ ok: false, code: 'unreadable-input' })); process.exit(1); }
  const result = await buildRoomReport(transcript, { audience: options.audience });
  if (!result.ok) { console.error(JSON.stringify({ ok: false, code: result.code, detail: result.detail ?? null })); process.exit(1); }
  const temp = options.out + '.part';
  writeFileSync(temp, result.bytes, { mode: 0o600 });
  renameSync(temp, options.out);
  console.log(JSON.stringify({ ok: true, out: options.out, sha256: createHash('sha256').update(result.bytes).digest('hex'), bytes: result.bytes.length,
    reportId: result.report.id, source: result.report.source, audience: result.report.audience, included: result.included, omitted: result.omitted,
    omissions: result.omissions }, null, 2));
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
