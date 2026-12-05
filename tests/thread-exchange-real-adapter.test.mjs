// The review step against the real pinned browser entry (vendor/private-exchange 1.1.0).
import assert from 'node:assert/strict';
import test from 'node:test';
import { createThreadExchangeReview } from '../chat/encounters/thread-exchange-review.mjs';
import * as real from '../vendor/private-exchange/browser.mjs';

const enc = v => new TextEncoder().encode(JSON.stringify(v));
const chat = id => ({ id, title: 'T' + id, systemPrompt: '', messages: [{ id: 'm1', role: 'user', content: 'hi' }], createdAt: 1, updatedAt: 1 });
async function opened() {
  const item = async (id, kind, bytes) => ({ id, kind, bytes, object: await real.objectIdentity(bytes) });
  return { ok: true, entries: [await item('h', 'history', enc({ format: 'plc-history/1', threads: [chat('a')] })), await item('wf1', 'workflow', enc({ steps: [1] }))] };
}
function rig(local = {}, extra = {}) {
  const state = { threads: [], memory: [], presets: [], workflows: [], characters: [], ...local };
  const log = [];
  const writers = {
    threads: { add: t => log.push('add ' + t.id), replace: t => log.push('replace ' + t.id) },
    workflows: { add: r => log.push('wf add ' + r.id), replace: r => log.push('wf replace ' + r.id) },
  };
  return { log, review: createThreadExchangeReview({ adapter: real, local: () => state, writers, newId: () => 'n1', confirmReplace: async () => true, ...extra }) };
}

test('chat and workflow rows are decided, then written through the writers', async () => {
  const { review, log } = rig();
  assert.deepEqual(review.open(await opened()).map(r => r.kind), ['history', 'workflow']);
  review.decide(0, 'add');
  await assert.rejects(review.apply(), { code: 'decision-required' });
  review.decide(1, 'add');
  await review.apply();
  assert.deepEqual(log, ['add a', 'wf add wf1']);
  assert.equal((await review.apply()).again, true);
  assert.equal(log.length, 2);
});

test('a differing workflow offers copy and replace; unconfirmed replace changes nothing', async () => {
  const { review, log } = rig({ workflows: [{ id: 'wf1', sha256: 'sha256:other' }] }, { confirmReplace: async () => false });
  review.open(await opened());
  assert.throws(() => review.decide(1, 'add'), { code: 'option-not-offered' });
  review.decide(0, 'skip'); review.decide(1, 'replace');
  await assert.rejects(review.apply(), { code: 'replace-not-confirmed' });
  assert.deepEqual(log, []);
});

test('a newer history format is refused whole', async () => {
  const { review } = rig();
  const bytes = enc({ format: 'plc-history/9', threads: [] });
  const open = { ok: true, entries: [{ id: 'h', kind: 'history', bytes, object: await real.objectIdentity(bytes) }] };
  assert.throws(() => review.open(open), { code: 'newer-format' });
});
