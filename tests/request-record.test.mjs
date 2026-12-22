// "What was sent" (T3432): the record a prompt keeps of each request to a connected provider (chat/core/request-record.mjs).
// REAL: the record, the thread model, the patch and commit of two tabs, the backup and history readers. STAND-INS: storage and Web Locks (tests/helpers/encounters-env.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { REQUEST_LIMITS, mergeRequests, normalizeRequest, normalizeRequests, withoutRequests } from '../chat/core/request-record.mjs';
import { branchThread, mergeThreads, normalizeMessage, normalizeThread, validateHistory } from '../chat/threads.mjs';
import { messagesForInference } from '../conversation-messages.mjs';
import { planPortableThreads, portableThread } from '../chat/transfer/portable-threads.mjs';
import { buildRichBackup, readRichBackup } from '../chat/transfer/portable-backup.mjs';
import { buildHistoryFile } from '../chat/transfer/file-formats.mjs';
import { createThreadExchangeReview } from '../chat/encounters/thread-exchange-review.mjs';
import { fakeLocks, memStorage, msg, openTab, thread } from './helpers/encounters-env.mjs';

const REPEAT = Number(process.env.CONC_REPEAT || 20);
const record = (over = {}) => ({ id: 'r1', kind: 'chat', origin: 'https://api.example.com', model: 'm-1', at: 5, data: { messages: 3, documents: 1 }, state: 'acknowledged', status: 200, ...over });
const chat = (requests = [record()]) => normalizeThread({ id: 't1', title: 'T', messages: [msg('u1', 'user', 'hello', { requests }), msg('a1', 'assistant', 'hi')], createdAt: 1, updatedAt: 1 });
const kept = (t) => t.messages[0].requests;

test('a record keeps its fields; a damaged one is dropped and the message stays', () => {
  assert.deepEqual(normalizeRequest(record()), record());
  for (const bad of [null, 'x', [], {}, record({ id: '' }), record({ id: 'x'.repeat(81) }), record({ origin: 'https://api.example.com/v1/chat?key=1' }), record({ origin: 'https://user:pw@api.example.com' }),
    record({ origin: 'javascript:alert(1)' }), record({ origin: '<img src=x>' }), record({ kind: '<b>' }), record({ state: null }), record({ at: 'now' }), record({ at: 1e300 })]) {
    const m = normalizeMessage(msg('u1', 'user', 'my words', { requests: [bad, record({ id: 'good' })] }));
    assert.equal(m.content, 'my words');
    assert.deepEqual(m.requests.map((r) => r.id), ['good'], JSON.stringify(bad));
  }
  for (const list of ['x', {}, [], [null], 7]) assert.equal('requests' in normalizeMessage(msg('u1', 'user', 'w', { requests: list })), false);
});

test('a record and a list are cut to their bounds', () => {
  const big = normalizeRequest(record({ model: 'm'.repeat(5000), status: 9999, data: { messages: 2.5, documents: -1, pictures: 1e9, memory: 4, ['x'.repeat(99)]: 1, ...Object.fromEntries(Array.from({ length: 26 }, (_, i) => ['k' + String.fromCharCode(97 + i), 1])) }, blob: 'x'.repeat(50000) }));
  assert.equal(big.model.length, 200);
  assert.equal('status' in big, false); assert.equal('blob' in big, false);
  assert.equal(big.data.memory, 4); assert.equal(Object.keys(big.data).length, REQUEST_LIMITS.kinds);
  for (const key of ['messages', 'documents', 'pictures']) assert.equal(key in big.data, false);
  const many = normalizeRequests(Array.from({ length: 5000 }, (_, i) => record({ id: 'r' + i, at: i })));
  assert.equal(many.length, REQUEST_LIMITS.perMessage);
  assert.equal(many.at(-1).id, 'r4999', 'the newest are kept');
  assert.equal(normalizeRequests([record(), record()]).length, 1, 'no id twice');
});

test('a record from a newer version comes out whole: another state, another kind of data, a small unknown field', () => {
  const newer = record({ state: 'authorized', data: { messages: 1, workflows: 2 }, budget: { limit: 3 } });
  assert.deepEqual(normalizeRequest(newer), newer);
});

test('the chat history file and the rich backup keep the records', () => {
  const source = chat();
  assert.deepEqual(kept(validateHistory(JSON.parse(JSON.stringify(buildHistoryFile([source])))).threads[0]), [record()]);
  assert.deepEqual(kept(portableThread(source)), [record()]);
  const back = readRichBackup(JSON.parse(JSON.stringify(buildRichBackup({ threads: [source] }, { characters: [], encounters: {} }))));
  assert.deepEqual(kept(back.threads[0]), [record()]);
  assert.deepEqual(planPortableThreads([source], back.threads).unchanged, ['t1'], 'restoring the same chat changes nothing');
});

test('every copy of a chat marks its records as copied and the original stays as it was', () => {
  const source = chat(), marked = [record({ copied: true })];
  assert.deepEqual(kept(branchThread(source)), marked);
  assert.deepEqual(kept(planPortableThreads([source], [source], { copy: true, makeId: () => 'new' }).added[0]), marked);
  const other = { ...source, title: 'changed' };
  assert.deepEqual(kept(mergeThreads([source], [other]).threads[1]), marked);
  assert.deepEqual(kept(mergeThreads([], [source]).threads[0]), [record()], 'a plain import is not a copy');
  assert.deepEqual(kept(source), [record()]);
});

test('a record never enters a request body', () => {
  const t = chat([record({ note: 'EXTRA' })]);
  assert.deepEqual(messagesForInference(t), [{ role: 'user', content: 'hello' }, { role: 'assistant', content: 'hi' }]);
});

test('a chat received from another person arrives without the records', async () => {
  const got = [];
  const row = { kind: 'history', status: 'new', summary: 's', options: ['add', 'skip'], thread: chat() };
  const review = createThreadExchangeReview({ adapter: { previewTransfer: () => ({ rows: [row] }), applyDecisions: () => {} }, local: () => ({}), newId: () => 'n', confirmReplace: async () => true,
    writers: { threads: { add: (t) => got.push(t) } } });
  review.open({}); review.decide(0, 'add'); await review.apply();
  assert.equal(got[0].messages[0].content, 'hello');
  assert.doesNotMatch(JSON.stringify(got), /requests|api\.example/);
  assert.doesNotMatch(JSON.stringify(withoutRequests(chat())), /requests/);
});

test('joining two tabs keeps what each added, settled or removed', () => {
  const a = record({ id: 'a', at: 1, state: 'unknown' }), b = record({ id: 'b', at: 2 }), settled = record({ id: 'a', at: 1 });
  assert.deepEqual(mergeRequests([a, b], [a], [settled]), [settled, b]);
  assert.deepEqual(mergeRequests([a, b], [a], []), [b]);
  assert.deepEqual(mergeRequests([settled], [], [b]), [settled, b]);
});

test('concurrency: tabs that record on the same prompt at once lose no record, no other change and no message', async () => {
  for (let round = 0; round < REPEAT; round++) {
    const N = 8, locks = fakeLocks(), storage = memStorage({ chatThreads: JSON.stringify([thread('t1', [msg('u1', 'user', 'hello')])]) });
    const tabs = Array.from({ length: N }, () => openTab({ storage, locks }));
    const own = (i) => record({ id: 'r' + i, at: i, state: 'unknown', status: undefined });
    // all start at once; one also leaves the prompt out of the context, one adds a message
    await Promise.all(tabs.map((tab, i) => {
      const m = tab.thread('t1').messages[0];
      m.requests = [own(i)];
      if (i === 3) m.excluded = true;
      if (i === 5) tab.thread('t1').messages.push(msg('a5', 'assistant', 'answer'));
      return tab.save();
    }));
    // then all settle at once
    const results = await Promise.all(tabs.map((tab, i) => { tab.thread('t1').messages[0].requests = [record({ id: 'r' + i, at: i })]; return tab.save(); }));
    assert.ok(results.every((r) => r.ok && !r.conflicts.length), JSON.stringify(results));
    const [stored] = tabs[0].stored(), prompt = stored.messages[0];
    assert.deepEqual(prompt.requests, Array.from({ length: N }, (_, i) => record({ id: 'r' + i, at: i })));
    assert.equal(prompt.excluded, true);
    assert.deepEqual(stored.messages.map((m) => m.id), ['u1', 'a5']);
  }
});

test('two tabs that change the words of one message still conflict', async () => {
  const locks = fakeLocks(), storage = memStorage({ chatThreads: JSON.stringify([thread('t1', [msg('u1', 'user', 'hello')])]) });
  const [a, b] = [openTab({ storage, locks }), openTab({ storage, locks })];
  a.thread('t1').messages[0].content = 'A'; await a.save();
  Object.assign(b.thread('t1').messages[0], { content: 'B', requests: [record()] });
  assert.equal((await b.save()).conflicts.length, 1);
  assert.equal(a.stored()[0].messages[0].content, 'A');
});
