import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  copyPortableEncounters, projectPortableEncounters, validatePortableEncounters,
} from '../chat/encounters/portable-encounters.mjs';
import {
  addParticipant, assistantId, emptyLedger, encounterId, ensureEncounter, mapHolder,
  openExternalEncounter, personId, projectThread, recordEvent,
} from '../chat/encounters/records.mjs';

function source() {
  const threads = [
    { id: 'parent', messages: [{ id: 'q', role: 'user', content: 'Ask' }, { id: 'a', role: 'assistant', content: 'Reply' }] },
    { id: 'branch', messages: [{ id: 'copied', role: 'assistant', content: 'Reply' }] },
    { id: 'temporary', temporary: true, messages: [] },
  ];
  const ledger = emptyLedger();
  const enc = ensureEncounter(ledger, 'parent').encounter;
  const branch = ensureEncounter(ledger, 'branch').encounter;
  ensureEncounter(ledger, 'temporary');
  const external = openExternalEncounter(ledger, 'standalone').encounter;
  const guest = addParticipant(ledger, { thread: 'parent' },
    { id: 'guest-id', kind: 'agent', name: 'Guest', standing: 'asserted', individualId: 'guest-individual' }).participant;
  assert.equal(mapHolder(ledger, guest.id, 'reader-holder').ok, true);
  const p = personId('parent'), a = assistantId('parent');
  const first = recordEvent(ledger, { id: 'ask', thread: 'parent', speaker: p, message: 'q', expression: 'person',
    modality: 'text', text: 'Ask', occurrence: { source: 'fixture', id: 'request' } }).event;
  recordEvent(ledger, { id: 'reply', thread: 'parent', speaker: guest.id, message: 'a', expression: 'external',
    modality: 'text', standing: 'reported', text: 'Reply', occurrence: { source: 'fixture', id: 'response' },
    audience: [p, a], causes: [first.id], runtime: 'source runtime', clock: { domain: 'fixture', source: { token: 'private' } } });
  branch.branchOf = { encounter: enc.id, at: 42 };
  branch.lineage = { copied: { encounter: enc.id, message: 'a', event: 'reply' } };
  return { ledger, threads, enc, branch, external };
}

test('projection preserves identity, scoped content and exact relationships without active authority', () => {
  const { ledger, threads, enc, branch, external } = source();
  ledger.events.reply.private = true;
  const all = projectPortableEncounters(ledger, threads, { includeStandalone: true });
  const parsed = validatePortableEncounters(JSON.parse(JSON.stringify(all)), threads);
  assert.deepEqual(parsed, all);
  assert.deepEqual(Object.keys(parsed.encounters), [enc.id, branch.id, external.id]);
  assert.equal(parsed.events.reply.speaker, 'guest-id');
  assert.equal(parsed.events.reply.content.text, 'Reply');
  assert.deepEqual(parsed.events.reply.audience.participants, [personId('parent'), assistantId('parent')]);
  assert.equal(parsed.events.reply.authority, 'none');
  assert.equal(parsed.events.reply.private, true);
  assert.equal(parsed.events.reply.runtime, undefined);
  assert.equal(parsed.events.reply.clock.source, undefined);
  assert.equal(parsed.participants['guest-id'].holders, undefined);
  assert.equal(parsed.holders, undefined);
  assert.equal(projectThread(parsed, threads[1]).get('copied').speakerName, 'Guest');
  assert.equal(ledger.events.reply.runtime.label, 'source runtime');
});

test('missing branch scope is explicit and cannot bind to a local event during restore', () => {
  const { ledger, threads, branch } = source();
  const scope = projectPortableEncounters(ledger, [threads[1]]);
  assert.equal(scope.encounters[branch.id].lineage, undefined);
  assert.equal(scope.encounters[branch.id].omittedLineage.copied.event, 'reply');
  assert.deepEqual(validatePortableEncounters(JSON.parse(JSON.stringify(scope)), [threads[1]]), scope);
  assert.equal(projectThread({ ...ledger, encounters: scope.encounters }, threads[1]).get('copied').standing, 'legacy');
});

test('copy remaps the whole closure, preserving source occurrence as historical provenance', () => {
  const { ledger, threads } = source();
  const all = projectPortableEncounters(ledger, threads);
  const copiedThreads = [{ ...threads[0], id: 'p-copy' }, { ...threads[1], id: 'b-copy' }];
  const copies = copyPortableEncounters(all, new Map([['parent', 'p-copy'], ['branch', 'b-copy']]));
  const parsed = validatePortableEncounters(JSON.parse(JSON.stringify(copies)), copiedThreads);
  const id = parsed.encounters[encounterId('p-copy')].msgs.a;
  const event = parsed.events[id];
  assert.notEqual(id, 'reply');
  assert.equal(event.authority, 'none');
  assert.equal(event.occ.source, 'plc:portable-copy');
  assert.deepEqual(event.copiedFrom, { event: 'reply', occurrence: 'response', source: 'fixture' });
  assert.deepEqual(event.audience.participants, [personId('p-copy'), assistantId('p-copy')]);
  assert.equal(parsed.events[event.causes[0]].message, 'q');
  assert.equal(projectThread(parsed, copiedThreads[1]).get('copied').event, id);
});

test('incoming records fail closed on authority, broken references, and tampered text', () => {
  const { ledger, threads } = source();
  const all = projectPortableEncounters(ledger, threads);
  const faults = [
    [r => { r.events.reply.authority = 'local-device'; }, /authority/],
    [r => { r.events.reply.runtime = { label: 'remote' }; }, /authority/],
    [r => { r.events.reply.content.text = 'changed'; }, /digest/],
    [r => { r.events.reply.audience.participants.push('unknown'); }, /audience/],
    [r => { r.events.reply.causes = ['unknown']; }, /lineage/],
    [r => { r.events.ask.occ = r.events.reply.occ; }, /duplicate source occurrence/],
    [r => { r.encounters[encounterId('branch')].lineage.copied.encounter = encounterId('branch'); }, /branch source/],
  ];
  for (const [change, expected] of faults) {
    const input = JSON.parse(JSON.stringify(all));
    change(input);
    assert.throws(() => validatePortableEncounters(input, threads), expected);
  }
});
