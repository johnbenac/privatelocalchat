// T1640 (T418 reading, D3): equal-name participants must be told apart on screen even when their ids end alike.
import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyLedger, addParticipant, recordEvent, ensureEncounter, projectThread } from '../chat/encounters/records.mjs';

function labelsFor(ids, names = ids.map(() => 'Chris')) {
  const l = emptyLedger();
  ensureEncounter(l, 't1', 1);
  ids.forEach((id, i) => assert.equal(addParticipant(l, { thread: 't1' }, { id, name: names[i], kind: 'human' }, 1).ok, true));
  const messages = ids.map((id, i) => ({ id: 'm' + i, role: 'user' }));
  ids.forEach((id, i) => assert.equal(recordEvent(l, { thread: 't1', speaker: id, expression: 'person', modality: 'text', text: 'hi ' + i, occurrence: { source: 's', id: 'm' + i }, message: 'm' + i, inTranscript: true }, 2).ok, true));
  const projected = projectThread(l, { id: 't1', messages });
  return messages.map((m) => projected.get(m.id).speakerName);
}

test('equal names whose ids share their last four characters get different labels', () => {
  const labels = labelsFor(['link-A/0001', 'link-B/0001']);
  assert.equal(new Set(labels).size, 2, JSON.stringify(labels));
  assert.ok(labels.every((l) => l.startsWith('Chris #')));
});

test('three equal names that end alike are all different', () => {
  const labels = labelsFor(['guest/a-0001', 'guest/b-0001', 'guest/c-0001']);
  assert.equal(new Set(labels).size, 3, JSON.stringify(labels));
});

test('labels that were already unambiguous keep their four-character form', () => {
  const labels = labelsFor(['p:one-aaaa', 'p:two-bbbb']);
  assert.deepEqual(labels, ['Chris #aaaa', 'Chris #bbbb']);
});

test('a single participant with a name has no suffix, and different names are not affected by an equal-name group', () => {
  const labels = labelsFor(['a/0001', 'b/0001', 'c/0001'], ['Chris', 'Chris', 'Dana']);
  assert.equal(labels[2], 'Dana');
  assert.notEqual(labels[0], labels[1]);
});
