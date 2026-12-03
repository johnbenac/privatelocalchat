import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { addParticipant, assistantId, digestOf, emptyLedger, encounterId,
  ensureEncounter, materializeLegacy, personId, recordEvent } from '../chat/encounters/records.mjs';
import { exportSelectedReport } from '../chat/encounters/selected-report.mjs';
import { readSelectedReport } from '../chat/encounters/selected-report-wire.mjs';

const thread = 'report-test';
const encounter = encounterId(thread);
const person = personId(thread);
const assistant = assistantId(thread);
const recipientIds = [person];
const exportOptions = { encounterId: encounter, recipientIds };

function ledger() {
  const value = emptyLedger();
  ensureEncounter(value, thread);
  return value;
}

function add(value, id, extra = {}) {
  const result = recordEvent(value, {
    encounter, id, speaker: person, occurrence: { source: 'plc:actual', id: 'src:' + id },
    standing: 'recorded', expression: 'person', modality: 'text', text: 'text ' + id, ...extra,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.event;
}

async function read(value, options = exportOptions) {
  const exported = await exportSelectedReport(value, options);
  assert.equal(exported.ok, true, JSON.stringify(exported));
  const result = await readSelectedReport(exported.bytes, { recipient: options.recipientIds[0] });
  assert.equal(result.ok, true, JSON.stringify(result));
  return { ...result, bytes: exported.bytes };
}

test('wire encoder stays byte-identical to the published T1842 reference', async () => {
  const bytes = await readFile(new URL('../chat/encounters/selected-report-wire.mjs', import.meta.url));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    '77b4ebfc3b6e7b68228b4a4385657969640df0fd4fbb27a8e4ed9e79c1f257fe');
});

test('one scoped export preserves exact attribution, canonical bytes and original ledger state', async () => {
  const value = ledger();
  const event = add(value, 'event', { speaker: assistant, expression: 'model', outcome: 'stopped',
    occurrence: { source: 'plc:upstream', id: 'upstream:event', digest: digestOf('source bytes') },
    text: 'Exact 🌍 text', runtime: 'nonreportable runtime', note: 'nonreportable note' });
  const before = structuredClone(value);
  const { report, bytes, standing } = await read(value);
  assert.equal(standing, 'reported');
  assert.deepEqual(report.events[0], {
    id: event.id, occ: event.occ, speaker: assistant, audience: recipientIds,
    sourceAudience: 'encounter', standing: 'recorded', expression: 'model', modality: 'text',
    outcome: 'stopped', content: { text: 'Exact 🌍 text', digest: digestOf('Exact 🌍 text') },
    clock: { domain: event.clock.domain, position: event.clock.position },
    corrects: null, supersedes: null, derivedFrom: [], causes: [],
  });
  assert.deepEqual(report.participants, [
    { id: person, kind: 'human', standing: 'local-device', individualId: null },
    { id: assistant, kind: 'agent', standing: 'runtime-projection', individualId: null },
  ]);
  assert.deepEqual((await exportSelectedReport(value, exportOptions)).bytes, bytes);
  assert.deepEqual(value, before);
  assert.deepEqual(await readSelectedReport(bytes, { recipient: assistant }), { ok: false, code: 'outside-audience' });
  assert.doesNotMatch(new TextDecoder().decode(bytes), /nonreportable|receivedMs|runtime-projection.*note/);
});

test('audience narrowing omits private rows and every dependent lineage edge without leaks', async () => {
  const value = ledger();
  add(value, 'visible');
  const excluded = add(value, 'excluded', { audience: [assistant], text: 'recipient-specific secret' });
  const hidden = add(value, 'private', { text: 'private secret' });
  hidden.private = true;
  add(value, 'dependent', { causes: [excluded.id, hidden.id], text: 'depending on a secret' });
  add(value, 'transitive', { causes: ['dependent'] });
  const { report, bytes } = await read(value);
  assert.deepEqual(report.events.map(e => e.id), ['visible']);
  assert.deepEqual(report.omissions, [
    { reason: 'outside-audience', count: 1 }, { reason: 'private', count: 1 },
    { reason: 'unavailable-lineage', count: 2 },
  ]);
  assert.doesNotMatch(new TextDecoder().decode(bytes), /recipient-specific|private secret|depending|excluded|transitive/);
});

test('later registration does not widen historical encounter scope', async () => {
  const value = ledger();
  add(value, 'older');
  const { participant } = addParticipant(value, { encounter },
    { name: 'Later person', id: 'person:later', kind: 'human' });
  add(value, 'explicit', { audience: [participant.id, person] });
  const { report } = await read(value, { encounterId: encounter, recipientIds: [participant.id, person] });
  assert.deepEqual(report.events.map(e => [e.id, e.sourceAudience]), [['explicit', 'list']]);
  assert.deepEqual(report.omissions, [{ reason: 'outside-audience', count: 1 }]);
});

test('audio and its transcript remain separate and corrections and causes keep their links', async () => {
  const value = ledger();
  add(value, 'original', { audience: [person, assistant], clock: { domain: 'clock:original', position: 8 } });
  add(value, 'audio', { modality: 'supplied-audio', text: null,
    occurrence: { source: 'plc:audio', id: 'audio:never-content', digest: digestOf('audio bytes') } });
  add(value, 'transcript', { standing: 'derived', modality: 'derived-text', derivedFrom: ['audio'],
    clock: { domain: 'clock:derived', position: 2 } });
  add(value, 'correction', { standing: 'correction', corrects: 'original', supersedes: 'transcript',
    causes: ['audio'], audience: [person] });
  const { report } = await read(value);
  const audio = report.events.find(event => event.id === 'audio');
  const transcript = report.events.find(event => event.id === 'transcript');
  const correction = report.events.find(event => event.id === 'correction');
  assert.equal(audio.content, null);
  assert.equal(audio.occ.digest, digestOf('audio bytes'));
  assert.equal(transcript.content.text, 'text transcript');
  assert.deepEqual(transcript.clock, { domain: 'clock:derived', position: 2 });
  assert.deepEqual(transcript.derivedFrom, ['audio']);
  assert.equal(correction.corrects, 'original');
  assert.equal(correction.supersedes, 'transcript');
  assert.deepEqual(correction.causes, ['audio']);
  assert.deepEqual(report.omissions, [{ reason: 'unsupported-modality', count: 1 }]);
});

test('refuses unresolved selected attribution, unrelated recipients and invalid explicit selections', async () => {
  const value = ledger();
  const saved = add(value, 'saved');
  saved.speaker = 'missing:source-speaker';
  assert.deepEqual(await exportSelectedReport(value, exportOptions), { ok: false, code: 'attribution' });
  assert.deepEqual(await exportSelectedReport(value, { encounterId: encounter, recipientIds: ['unrelated'] }),
    { ok: false, code: 'attribution' });
  assert.deepEqual(await exportSelectedReport(value, { ...exportOptions, eventIds: ['elsewhere'] }),
    { ok: false, code: 'event-selection' });
  saved.speaker = person;
  const only = await read(value, { ...exportOptions, eventIds: ['saved'] });
  assert.equal(only.report.events[0].id, 'saved');
});

test('explicit selection does not automatically add an unselected lineage source', async () => {
  const value = ledger();
  add(value, 'source');
  add(value, 'dependent', { causes: ['source'] });
  add(value, 'independent');
  const { report } = await read(value, { ...exportOptions, eventIds: ['dependent', 'independent'] });
  assert.deepEqual(report.events.map(event => event.id), ['independent']);
  assert.deepEqual(report.omissions, [
    { reason: 'not-selected', count: 1 }, { reason: 'unavailable-lineage', count: 1 },
  ]);
});

test('default selection omits unattributed legacy rows and explicit legacy selection refuses', async () => {
  const value = ledger();
  const legacy = materializeLegacy(value, {
    thread, message: 'older', text: 'unattributed old message', role: 'user',
  });
  assert.equal(legacy.ok, true);
  add(value, 'attributed');
  const { report, bytes } = await read(value);
  assert.deepEqual(report.events.map(event => event.id), ['attributed']);
  assert.deepEqual(report.omissions, [{ reason: 'not-selected', count: 1 }]);
  assert.doesNotMatch(new TextDecoder().decode(bytes), /unattributed old message/);
  assert.deepEqual(await exportSelectedReport(value, { ...exportOptions, eventIds: [legacy.event.id] }),
    { ok: false, code: 'attribution' });
});
