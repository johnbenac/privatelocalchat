import assert from 'node:assert/strict';
import test from 'node:test';
import { createCharacterContext } from '../chat/context/character-context.mjs';
import { createReceiverContext } from '../chat/context/receiver-context.mjs';
import { encounterId, personId } from '../chat/encounters/records.mjs';

const thread = { id: 'design-test' };
const receiver = { id: 'r1', kind: 'agent', individualId: 'kept-1', name: 'Same', encounter: encounterId(thread.id) };
const twin = { ...receiver, id: 'r2', individualId: 'kept-2' };
const subject = { id: 'sub', summary: 'Premise for the first record', aspects: [
  { id: 'author-only', definition: 'core:identity', scope: { kind: 'subject' }, value: { premise: 'hidden premise' },
    claims: [{ visibility: 'author-only' }] },
  { id: 'lore', definition: 'authored:lore-v1', scope: { kind: 'subject' }, value: { budgetChars: 17, entries: [
    { id: 'public', text: 'public lore', audience: ['public'], eligibleInputs: ['begin'] },
    { id: 'private', text: 'mapped', audience: ['named'] },
    { id: 'context', text: 'foreign', audience: ['public'], contexts: ['other-context'] },
    { id: 'overflow', text: 'skip me', audience: ['public'], priority: 0 }
  ] } }
] };
function saved(individualId, source = subject) {
  return { ok: true, record: { individualId, recordVersion: 1, source: { root: 'sha256:fixture' }, subject: { id: source.id } },
    candidate: { design: { designId: 'claimed-design', revision: '1.0.0', standing: 'authored' },
      package: { content: { subjects: [source] } } } };
}

test('verified ID, explicit lore gates, budget and authored provenance', async () => {
  let valid = true;
  const lookup = createCharacterContext({ open: async id => ({
    ...saved(id, id === 'kept-1' ? subject : { id: 'second', summary: 'Other design' }), current: () => valid
  }) });
  const result = await lookup(thread, receiver, { handleMap: { named: receiver.id } }, 'begin');
  assert.deepEqual(result.entries.map(item => item.text), [subject.summary, 'public lore', 'mapped']);
  assert.deepEqual(result.entries[1].authored.audience, ['public']);
  assert.deepEqual(result.entries[2].audience, [receiver.id]);
  assert.equal(result.entries[0].authored.standing, 'authored');
  assert.deepEqual(result.entries[0].audience, [receiver.id, personId(thread.id)]);
  assert.equal(result.current(), true);
  assert.deepEqual((await lookup(thread, twin, {}, 'begin')).entries.map(item => item.text), ['Other design']);
  valid = false;
  assert.equal(result.current(), false);
  const wrong = createCharacterContext({ open: async () => saved(twin.individualId) });
  assert.deepEqual((await wrong(thread, receiver, {})).entries, []);
  assert.deepEqual((await lookup({ ...thread, temporary: true }, receiver, {})).entries, []);
});

test('scope reaches provider projection and changes fence stale context without recycling its reply', async () => {
  let current = true, revision = 1;
  const staleReply = { id: 'stale', encounter: encounterId(thread.id), standing: 'recorded',
    speaker: receiver.id, state: 'final', audience: { scope: 'encounter' }, content: { text: 'private old output' },
    occ: { source: 'plc:admitted-context-reply', id: 'old' } };
  const encounters = { project: () => ({ old: { event: staleReply.id } }),
    participants: () => [receiver, twin], events: () => [staleReply] };
  const compose = createReceiverContext({ encounters, policy: () => ({ revision, legacyTranscript: 'include', handleMap: { named: receiver.id } }),
    characterContext: createCharacterContext({ open: async id => ({
      ...saved(id), current: () => current
    }) }) });
  const result = await compose({ thread, receiver: receiver.id, scheduledScope: { events: [], inputId: 'begin' },
    view: { messages: [{ id: 'old', role: 'assistant', content: 'private old output' }],
      summary: { upTo: 1, text: 'edited old output', edited: true } } });
  assert.deepEqual(result.options.preamble, [subject.summary, 'public lore', 'mapped']);
  assert.equal(result.view.summary, undefined);
  assert.ok(result.excluded.some(item => item.id === 'summary'));
  assert.ok(result.excluded.some(item => item.reason === 'scoped-package-result'));
  assert.equal(result.sourcesCurrent(), true);
  revision++;
  assert.equal(result.sourcesCurrent(), false);
  const newer = await compose({ thread, receiver: receiver.id, view: { messages: [] } });
  current = false;
  assert.equal(newer.sourcesCurrent(), false);
});

test('twenty four-reader races fence mutations without retargeting any in-flight receiver', async () => {
  for (let round = 0; round < 20; round++) {
    let current = true, release;
    const barrier = new Promise(resolve => { release = resolve; });
    const reads = [];
    const source = createCharacterContext({ async open(id) {
      reads.push(id);
      const found = saved(id, id === receiver.individualId ? subject : { id: 'second', summary: 'Other design' });
      await barrier;
      return { ...found, current: () => current };
    } });
    const callers = [receiver, twin, receiver, twin];
    const pending = callers.map(who => source(thread, who, {}));
    assert.deepEqual(reads, callers.map(who => who.individualId));
    current = false;
    release();
    const results = await Promise.all(pending);
    for (let index = 0; index < results.length; index++) {
      assert.equal(results[index].current(), false);
      assert.equal(results[index].stale, true);
      assert.deepEqual(results[index].entries, []);
    }
  }
});

test('authored context that becomes stale while gathering other inputs never reaches a processing stage', async () => {
  let current = true, staged = false;
  const compose = createReceiverContext({
    encounters: { project: () => ({}), participants: () => [receiver], events: () => [] },
    characterContext: createCharacterContext({ open: async id => ({ ...saved(id), current: () => current }) }),
    async documents() { current = false; return []; },
    stages: { retrieve() { staged = true; return []; } }
  });
  const result = await compose({ thread, receiver: receiver.id, view: { messages: [] } });
  assert.equal(result.error.code, 'context-changed');
  assert.deepEqual(result.items, []);
  assert.equal(staged, false);
});


test('invisible audience handles cannot authorize lore even with an exact stored mapping', async () => {
  const invisible = '\u200b\u0001 ';
  const source = { ...subject, aspects: [{ id: 'lore', definition: 'authored:lore-v1',
    scope: { kind: 'subject' }, value: { entries: [{ id: 'hidden', text: 'withheld', audience: [invisible] }] } }] };
  const lookup = createCharacterContext({ open: async id => ({ ...saved(id, source), current: () => true }) });
  const result = await lookup(thread, receiver, { handleMap: { [invisible]: receiver.id } });
  assert.deepEqual(result.entries.map(entry => entry.text), [subject.summary]);
});
