// The review step against the real pinned browser entry (vendor/private-exchange 1.1.0).
import assert from 'node:assert/strict';
import test from 'node:test';
import { createThreadExchangeReview } from '../chat/encounters/thread-exchange-review.mjs';
import * as real from '../vendor/private-exchange/browser.mjs';
import { readWorkflowResource } from '../vendor/authored-profiles/workflow-resource/index.mjs';
import { readFileSync } from 'node:fs';

// Cosmogenitor's own fixtures for its workflow resource (vendor/authored-profiles, pinned)
const FIXTURES = 'vendor/authored-profiles/tests/fixtures/workflow-resource/';
const fixture = name => new Uint8Array(readFileSync(FIXTURES + name));

const enc = v => new TextEncoder().encode(JSON.stringify(v));
const chat = id => ({ id, title: 'T' + id, systemPrompt: '', messages: [{ id: 'm1', role: 'user', content: 'hi' }], createdAt: 1, updatedAt: 1 });
async function opened() {
  const item = async (id, kind, bytes) => ({ id, kind, bytes, object: await real.objectIdentity(bytes) });
  return { ok: true, entries: [await item('h', 'history', enc({ format: 'plc-history/1', threads: [chat('a')] })), await item('wf1', 'workflow', fixture('accepted.json'))] };
}
function rig(local = {}, extra = {}) {
  const state = { threads: [], memory: [], presets: [], workflows: [], characters: [], ...local };
  const log = [];
  const writers = {
    threads: { add: t => log.push('add ' + t.id), replace: t => log.push('replace ' + t.id) },
    workflows: { add: r => log.push('wf file ' + r.id + ' ' + r.title + ' ' + r.bytes.length) },
  };
  return { log, review: createThreadExchangeReview({ adapter: real, local: () => state, writers, newId: () => 'n1', confirmReplace: async () => true, readWorkflow: readWorkflowResource, ...extra }) };
}

test('chat and workflow rows are decided, then written through the writers', async () => {
  const { review, log } = rig();
  assert.deepEqual(review.open(await opened()).map(r => r.kind), ['history', 'workflow']);
  review.decide(0, 'add');
  await assert.rejects(review.apply(), { code: 'decision-required' });
  review.decide(1, 'add');
  await review.apply();
  assert.deepEqual(log, ['add a', 'wf file wf1 Review an edited note ' + fixture('accepted.json').length], 'the exact checked bytes are offered as a file, named by the title');
  assert.equal((await review.apply()).again, true);
  assert.equal(log.length, 2);
});

test('a received workflow is checked, named by its title and described; only saving it as a file or skipping is offered', async () => {
  const { review } = rig({ workflows: [{ id: 'wf1', sha256: 'sha256:other' }] });
  const rows = review.open(await opened());
  assert.deepEqual(rows[1].options, ['add', 'skip'], 'nothing is kept in the app, so there is nothing to copy or replace');
  assert.equal(rows[1].summary, 'workflow \u201cReview an edited note\u201d');
  const text = review.describe(1);
  for (const part of ['Review an edited note', 'fixture:review-note 1', 'Takes: note', 'Gives: text', 'Steps: revise', 'Edit a note (fixture:edit-note 0)', 'does not run workflows'])
    assert.ok(text.includes(part), part + ' in:\n' + text);
  assert.throws(() => review.describe(0), { code: 'not-a-workflow' });
});

test("a workflow the validator refuses, or one of a newer format, refuses the whole transfer with the validator's reason", async () => {
  for (const name of ['refused-duplicate-field.json', 'refused-newer-package.json']) {
    const { review } = rig();
    const bytes = fixture(name);
    const open = { ok: true, entries: [{ id: 'wf9', kind: 'workflow', bytes, object: await real.objectIdentity(bytes) }] };
    assert.throws(() => review.open(open), (e) => e.code === 'invalid-workflow' && /Nothing was changed\.$/.test(e.message), name);
  }
});

test('without the validator a workflow can only be skipped', async () => {
  const { review, log } = rig({}, { readWorkflow: null });
  const rows = review.open(await opened());
  assert.deepEqual(rows[1].options, ['skip']);
  assert.match(rows[1].summary, /this version cannot keep it yet/);
  review.decide(0, 'skip'); review.decide(1, 'skip');
  await review.apply();
  assert.deepEqual(log, []);
});

test('a newer history format is refused whole', async () => {
  const { review } = rig();
  const bytes = enc({ format: 'plc-history/9', threads: [] });
  const open = { ok: true, entries: [{ id: 'h', kind: 'history', bytes, object: await real.objectIdentity(bytes) }] };
  assert.throws(() => review.open(open), { code: 'newer-format' });
});
