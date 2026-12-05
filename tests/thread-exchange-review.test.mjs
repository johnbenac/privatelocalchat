import assert from 'node:assert/strict';
import test from 'node:test';
import { createThreadExchangeReview } from '../chat/encounters/thread-exchange-review.mjs';
import { adapterDouble } from './helpers/thread-adapter-double.mjs';

const msg = (role, content) => ({ id: role + content, role, content });
const chat = (id, title, extra = {}) => ({ id, title, systemPrompt: '', messages: [msg('user', 'hi'), msg('assistant', 'hello')], createdAt: 1, updatedAt: 1, ...extra });

function rig({ threads = [], memory = [], presets = [], held = () => false, confirm = async () => true, file } = {}) {
  const state = { threads: [...threads], memory: [...memory], presets: [...presets] };
  const log = [];
  const writers = {
    threads: { add: t => { state.threads.push(t); log.push('add ' + t.id); }, replace: t => { state.threads = state.threads.map(o => (o.id === t.id ? t : o)); log.push('replace ' + t.id); } },
    memory: { add: m => { state.memory.push(m); log.push('mem'); } },
    presets: { add: p => { state.presets.push(p); log.push('preset'); } },
  };
  let n = 0;
  const review = createThreadExchangeReview({ adapter: adapterDouble, local: () => state, writers, newId: () => 'fresh-' + (++n), heldReadOnly: held, confirmReplace: confirm });
  const opened = { ok: true, entries: [{ id: 'e1', file: file ?? { format: 'plc-history/1', threads: [chat('a', 'A'), chat('b', 'B changed')], memory: { items: [{ text: 'likes tea' }] }, presets: [{ name: 'p1' }] } }] };
  return { review, state, log, opened };
}

test('nothing is written until every row is decided', async () => {
  const { review, state, log, opened } = rig({ threads: [chat('b', 'B')] });
  const rows = review.open(opened);
  assert.equal(rows.length, 4);
  review.decide(0, 'add');
  await assert.rejects(review.apply(), { code: 'decision-required' });
  assert.deepEqual(log, []);
  assert.equal(state.threads.length, 1);
});

test('only offered options are accepted; identical rows only skip', () => {
  const { review, opened } = rig({ threads: [chat('a', 'A')] });
  review.open({ ...opened, entries: [{ id: 'e', file: { format: 'plc-history/1', threads: [chat('a', 'A')] } }] });
  assert.throws(() => review.decide(0, 'replace'), { code: 'option-not-offered' });
  assert.throws(() => review.decide(0, 'add'), { code: 'option-not-offered' });
});

test('add, copy (fresh id), skip write through the real writers', async () => {
  const { review, state, log, opened } = rig({ threads: [chat('b', 'B')] });
  review.open(opened);
  review.decide(0, 'add'); review.decide(1, 'copy'); review.decide(2, 'add'); review.decide(3, 'skip');
  const out = await review.apply();
  assert.deepEqual(log, ['add a', 'add fresh-1', 'mem']);
  assert.equal(out.added, 2); assert.equal(out.copied, 1); assert.equal(out.skipped, 1);
  assert.equal(state.threads.find(t => t.id === 'b').title, 'B');
  assert.match(state.threads.find(t => t.id === 'fresh-1').title, /copy/);
});

test('replace is never silent: refused confirmation changes nothing', async () => {
  const { review, state, log, opened } = rig({ threads: [chat('b', 'B')], confirm: async () => false });
  review.open(opened);
  review.decide(0, 'add'); review.decide(1, 'replace'); review.decide(2, 'skip'); review.decide(3, 'skip');
  await assert.rejects(review.apply(), { code: 'replace-not-confirmed' });
  assert.deepEqual(log, []);
  assert.equal(state.threads.length, 1);
});

test('confirmed replace overwrites; applying again changes nothing', async () => {
  const { review, state, log, opened } = rig({ threads: [chat('b', 'B')] });
  review.open(opened);
  review.decide(0, 'skip'); review.decide(1, 'replace'); review.decide(2, 'skip'); review.decide(3, 'skip');
  await review.apply();
  assert.equal(state.threads[0].title, 'B changed');
  const again = await review.apply();
  assert.equal(again.again, true);
  assert.equal(log.length, 1);
});

test('a newer format is refused whole; a store held read-only is refused', () => {
  const newer = rig({ file: { format: 'plc-history/9', threads: [chat('z', 'Z')] } });
  assert.throws(() => newer.review.open(newer.opened), { code: 'newer-format' });
  const held = rig({ held: store => store === 'threads' });
  assert.throws(() => held.review.open(held.opened), { code: 'held-read-only' });
});

test('unknown fields on a received chat survive (keepUnknown)', async () => {
  const { review, state, opened } = rig({ file: { format: 'plc-history/1', threads: [chat('a', 'A', { futureField: { x: 1 } })] } });
  review.open(opened);
  review.decide(0, 'add');
  await review.apply();
  assert.deepEqual(state.threads[0].futureField, { x: 1 });
});

test('rendering a received chat is plain text', () => {
  const { review, opened } = rig();
  review.open(opened);
  assert.match(review.render(0), /^# A\nuser: hi\nassistant: hello$/);
});
