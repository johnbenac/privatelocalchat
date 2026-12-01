import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createObservationAdmission } from '../chat/encounters/observation-admission.mjs';
import { createEncounters } from '../chat/encounters/encounters.mjs';
import { createReceiverContext } from '../chat/context/receiver-context.mjs';
import { normalizeThread } from '../chat/threads.mjs';
import { memStorage, fakeLocks, thread } from './helpers/encounters-env.mjs';

const files = new URL('./fixtures/continuity/', import.meta.url);
const pin = JSON.parse(readFileSync(new URL('PROVENANCE.json', files)));
const bytes = readFileSync(new URL(pin.file, files));
assert.equal(createHash('sha256').update(bytes).digest('hex'), pin.sha256);
const fixture = JSON.parse(bytes);
const report = fixture.events.find(event => event.id === 'event:private-report');
const recipient = 'participant:resident';
const excluded = 'participant:chris-b';
const threadId = 'report-room';
const approval = {
  sourceId: report.source, policyId: 'approved-report', policyRevision: 2,
  sourceAudience: 'participants', kind: 'report', thread: threadId,
  speaker: report.speaker, audience: report.audience
};

const observation = overrides => ({
  type: 'observation', standing: 'observation', sourceId: approval.sourceId, policyId: approval.policyId,
  policyRevision: approval.policyRevision, audience: approval.sourceAudience, kind: approval.kind,
  id: report.occurrence, revision: 1, deleted: false, freshness: 'current', continuity: 'unbroken',
  data: { text: report.content }, ...overrides
});

async function world() {
  const conversation = thread(threadId, []);
  const storage = memStorage();
  const host = createEncounters({
    storage, locks: fakeLocks(), threads: () => [conversation], normalizeThread,
    newId: () => 'synthetic-id', showToast() {}, now: () => 5000
  });
  host.init();
  for (const p of fixture.participants) {
    const spec = { thread: threadId, id: p.id, name: p.name, kind: p.individual ? 'agent' : 'human' };
    if (p.individual) spec.individualId = p.individual;
    assert.equal((await host.facade.registerParticipant(spec)).ok, true);
  }
  const context = createReceiverContext({ encounters: host.facade });
  return {
    host, conversation,
    admitWith: selected => createObservationAdmission({ encounters: host.facade, approval: selected }).admit,
    events: () => host.facade.events({ thread: threadId }),
    contextFor: receiver => context({ thread: conversation, receiver, view: { messages: conversation.messages } })
  };
}

test('locally attributed T412 observation reaches only its approved receivers through the real context projection', async () => {
  const w = await world();
  const admit = w.admitWith(approval);
  // These asserted transport/payload details do not set the local speaker, transcript or audience.
  const result = await admit(observation({
    by: excluded, transcript: true, speaker: excluded, role: 'assistant',
    data: { text: report.content, audience: [excluded], secret: 'unselected source field' }
  }));
  assert.deepEqual(result, { ok: true, duplicate: false });
  const [event] = w.events();
  assert.equal(event.standing, 'reported');
  assert.equal(event.expression, 'external');
  assert.equal(event.speaker, approval.speaker);
  assert.deepEqual(event.audience, { scope: 'list', participants: approval.audience });
  assert.equal(event.authority, 'none');
  assert.equal(event.observed, false);
  assert.equal(event.message, null);
  assert.equal(event.inTranscript, false);
  assert.deepEqual(w.conversation.messages, []);
  assert.doesNotMatch(JSON.stringify(event), /unselected source field/);

  const admitted = await w.contextFor(recipient);
  const denied = await w.contextFor(excluded);
  assert.equal(admitted.items.find(item => item.provenance.eventId === event.id)?.text, report.content);
  assert.match(JSON.stringify(admitted.options.preamble), /Report \(standing: reported\):.*The lamp was blue/s);
  assert.ok(denied.excluded.some(item => item.id === event.id && item.reason === 'audience'));
  assert.doesNotMatch(JSON.stringify(denied), /The lamp was blue/);
});

test('only a current, continuously delivered text observation matching the selected policy reaches recording', async () => {
  const w = await world();
  const admit = w.admitWith(approval);
  assert.throws(() => w.admitWith({ ...approval, audience: 'encounter' }), /local source/);
  const cases = [
    [{ sourceId: 'different-source' }, 'observation-not-approved'],
    [{ policyId: 'different-policy' }, 'observation-not-approved'],
    [{ policyRevision: 1 }, 'observation-not-approved'],
    [{ audience: 'everyone' }, 'observation-not-approved'],
    [{ kind: 'document' }, 'observation-not-approved'],
    [{ standing: 'memory' }, 'invalid-observation'],
    [{ revision: 0 }, 'invalid-observation'],
    [{ freshness: 'unknown' }, 'observation-continuity-unproven'],
    [{ freshness: 'behind' }, 'observation-continuity-unproven'],
    [{ continuity: 'resynced', afterGap: true }, 'observation-continuity-unproven'],
    [{ deleted: true }, 'observation-deletion-unmapped'],
    [{ data: { text: ' ' } }, 'observation-text-unmapped'],
    [{ data: { text: 'x'.repeat(16 * 1024 + 1) } }, 'observation-text-unmapped']
  ];
  for (const [data, code] of cases) assert.deepEqual(await admit(observation(data)), { ok: false, code });
  assert.deepEqual(await w.admitWith({ ...approval, speaker: 'unregistered' })(observation()),
    { ok: false, code: 'observation-speaker-unregistered' });
  assert.deepEqual(await w.admitWith({ ...approval, audience: ['unregistered'] })(observation()),
    { ok: false, code: 'observation-audience-unregistered' });
  assert.deepEqual(w.events(), []);
});

test('same source/entity revision replays once; revisions, sources and mapping conflicts stay distinct', async () => {
  const w = await world();
  const admit = w.admitWith(approval);
  // All four actors enter the same ledger lock; one result is a new event and each
  // replay returns only a receipt. The new revision is a separate report.
  for (let revision = 1; revision <= 20; revision++) {
    const results = await Promise.all(Array.from({ length: 4 }, () => admit(observation({ revision }))));
    assert.ok(results.every(result => result.ok));
    assert.equal(results.filter(result => !result.duplicate).length, 1);
    assert.equal(w.events().length, revision);
  }
  assert.deepEqual(await admit(observation({ data: { text: 'different text' } })),
    { ok: false, code: 'occurrence-conflict' });
  const remapped = w.admitWith({ ...approval, audience: [excluded], policyRevision: 3 });
  assert.deepEqual(await remapped(observation({ policyRevision: 3 })),
    { ok: false, code: 'observation-mapping-conflict' });
  assert.equal(w.events().length, 20);
  const otherSource = 'another-source';
  assert.equal((await w.admitWith({ ...approval, sourceId: otherSource })(observation({ sourceId: otherSource }))).duplicate, false);
  assert.equal(w.events().length, 21);
  assert.equal(new Set(w.events().map(event => event.occ.id)).size, 21);
  assert.doesNotMatch(JSON.stringify(await w.contextFor(excluded)), /The lamp was blue/);
});
