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
import { coordFor, fakeLocks, memStorage, msg, openTab as openPlainTab, thread } from './helpers/encounters-env.mjs';
import { memoryBackend } from '../chat/encounters/coordination.mjs';

// the tabs of one browser share one coordination record (a stand-in for IndexedDB)
const backends = new WeakMap();
function openTab({ storage, locks }) {
  if (!backends.has(storage)) backends.set(storage, memoryBackend());
  return openPlainTab({ storage, locks, storeOptions: { coordination: coordFor(storage, backends.get(storage)) } });
}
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

// ---- the writer: the real sender, thread model, commit and ledger of one or more tabs; stand-ins: fetch, the DOM, storage and Web Locks ---------------------------
import { createEvents } from '../chat/events.mjs';
import { outcomeOf } from '../chat/encounters/save-outcome.mjs';
import { assistantId } from '../chat/encounters/records.mjs';
import { countData, createRequestRecorder, requestLines } from '../chat/core/request-recorder.mjs';
import * as model from '../chat/threads.mjs';

const noop = () => {};
const el = () => ({ hidden: true, textContent: '' });
globalThis.document ??= { getElementById: el, querySelectorAll: () => [] };
const { createSender } = await import('../chat/core/sender.mjs');
const { createImageProvider } = await import('../chat/provider/image-provider.mjs');
// after the imports: with a window already there the vault opens a BroadcastChannel, which keeps the test process alive
globalThis.window ??= { location: { href: 'http://localhost:18171/' }, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };

const SECRET = 'sk-SECRET-key', WORDS = 'PRIVATE words';
const API = { kind: 'api', endpoint: 'https://api.example.com/private/v1', model: 'm-1', format: 'chat', label: 'm-1', providerName: 'P', token: SECRET };
const LOCAL = { kind: 'local', label: 'local', tier: null, model: null, artifact: null };
const answer = (text = 'fine') => new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
const refusal = (status) => new Response(JSON.stringify({ error: { message: 'no' } }), { status, headers: { 'Content-Type': 'application/json' } });

function sending({ storage, locks = fakeLocks(), fetch, collect = [], extra = {} }) {
  const tab = openTab({ storage, locks }), events = createEvents(), sent = [];
  for (const part of collect) events.on('context:collect', part);
  const save = async (ids) => outcomeOf(await tab.save(), ids);
  const sender = createSender({ g: {}, events, M: () => ({ model }), STATUS: () => model.STATUS, CONTINUE_PROMPT: 'go on', getThread: tab.thread, currentThreadId: () => null, currentThread: () => tab.thread('t1'),
    persistThreads: save, saveThreads: () => save(), messagesView: { renderMessages: noop, schedulePaint: noop, generatingLabel: () => '', prep: null }, updateChatAvailability: noop, updateSendButtonDisabled: noop,
    provider: { authErrors: 0, config: {} }, updateAuthGuidance: noop, isAuthError: () => false, renderThreadList: noop, offline: null, moduleBase: () => new URL('../', import.meta.url).href,
    docsUi: { apiMessages: async (messages) => messages.map(({ images, ...m }) => (images ? { ...m, content: [{ type: 'text', text: m.content }, ...images.slice(0, 1).map(() => ({ type: 'image_url', image_url: { url: 'data:,PIXELS' } }))] } : m)) }, ...extra });
  globalThis.fetch = async (url, init) => { sent.push({ url, init, stored: tab.stored() }); return fetch(url, init, sent.length); };
  return { tab, sender, sent, records: () => tab.stored()[0].messages[0].requests, message: () => tab.stored()[0].messages[0] };
}
const realFetch = globalThis.fetch, realError = console.error;
const logged = []; console.error = (...a) => { logged.push(a); };
test.after(() => { globalThis.fetch = realFetch; console.error = realError; });
const seeded = (...messages) => memStorage({ chatThreads: JSON.stringify([thread('t1', messages.length ? messages : [msg('u1', 'user', WORDS)])]) });
const shape = (list) => list.map(({ state, status }) => [state, status]);

test('an answered request: unknown is stored before it goes out, acknowledged after', async () => {
  const r = sending({ storage: seeded(), fetch: () => answer() });
  await r.sender.runReply('t1', { execution: API });
  assert.equal(r.sent.length, 1);
  const before = r.sent[0].stored[0].messages[0].requests;
  assert.deepEqual(shape(before), [['unknown', undefined]]);
  const [record] = r.records();
  assert.deepEqual({ ...record, id: 'x', at: 1 }, { id: 'x', kind: 'chat', origin: 'https://api.example.com', model: 'm-1', at: 1, data: { messages: 1 }, state: 'acknowledged', status: 200 });
  assert.equal(record.id, before[0].id);
  assert.equal(r.tab.stored()[0].messages[1].content, 'fine');
});

test('a fault in the recorder never stops a message', async () => {
  const warn = console.warn; console.warn = () => {};
  try {
    const broken = Object.defineProperty({ role: 'user', content: 'x' }, 'requests', { get() { throw new Error('broken'); }, set() { throw new Error('broken'); } });
    const recorder = createRequestRecorder(broken, { endpoint: 'https://api.example.com/v1', model: 'm-1', changed() { throw new Error('broken'); } });
    recorder.open();
    const answered = recorder.post({ url: 'https://api.example.com/v1/chat/completions', pictures: 0 });
    assert.equal(typeof answered, 'function');
    answered(200); recorder.close();
    assert.deepEqual(countData({ messages: null, view: null }), {});
  } finally { console.warn = warn; }
});

test('a refusal, a resend, no network: each request is on the prompt with what came back', async () => {
  for (const [fetch, want] of [
    [() => refusal(401), [['acknowledged', 401]]],
    [(u, i, n) => (n === 1 ? refusal(400) : answer()), [['acknowledged', 400], ['acknowledged', 200]]],
    [(u, i, n) => { if (n === 1) return refusal(422); throw new TypeError('Failed to fetch'); }, [['acknowledged', 422], ['unknown', undefined]]],
    [() => { throw new TypeError('Failed to fetch'); }, [['unknown', undefined]]]
  ]) {
    const r = sending({ storage: seeded(), fetch });
    await r.sender.runReply('t1', { execution: API });
    assert.deepEqual(shape(r.records()), want);
    assert.equal(r.sent.length, want.length, 'recording does not change how often a request is made');
    assert.equal(new Set(r.records().map((x) => x.id)).size, want.length);
  }
});

test('stopped before a response: the empty reply goes, the record stays unknown', async () => {
  const g = {}, started = Promise.withResolvers();
  const r = sending({ storage: seeded(), extra: { g }, fetch: (u, init) => new Promise((_, reject) => { init.signal.addEventListener('abort', () => reject(init.signal.reason)); started.resolve(); }) });
  const done = r.sender.runReply('t1', { execution: API });
  await started.promise; g.gen.controller.abort(); await done;
  assert.equal(r.tab.stored()[0].messages.length, 1);
  assert.deepEqual(shape(r.records()), [['unknown', undefined]]);
});

test('a page that closes after the save shows unknown when it is opened again', async () => {
  const storage = seeded(), started = Promise.withResolvers();
  const r = sending({ storage, fetch: () => { started.resolve(); return new Promise(noop); } });
  r.sender.runReply('t1', { execution: API });
  await started.promise;
  const again = openTab({ storage, locks: fakeLocks() });
  assert.deepEqual(shape(again.thread('t1').messages[0].requests), [['unknown', undefined]]);
  assert.match(requestLines(again.thread('t1').messages[0].requests[0]).at(-1)[1], /^Unknown\. No answer reached this app/);
});

test('nothing went out, nothing is recorded: on this device, a stop before the request, a context that fails, a save that is refused', async () => {
  globalThis.window.localModels = { mode: 'local', ready: true, generate: async () => 'here' };
  const local = sending({ storage: seeded(), fetch: () => assert.fail('no network on this device') });
  await local.sender.runReply('t1', { execution: { ...LOCAL, models: globalThis.window.localModels } });
  delete globalThis.window.localModels;
  assert.equal(local.tab.stored()[0].messages[1].content, 'here');
  assert.equal(local.records(), undefined);

  const g = {}, stopped = sending({ storage: seeded(), extra: { g, docsUi: { apiMessages: async (m) => { g.gen.controller.abort(); return m; } } }, fetch: () => assert.fail('stopped') });
  await stopped.sender.runReply('t1', { execution: API });
  assert.equal(stopped.records(), undefined);

  const broken = sending({ storage: seeded(), extra: { events: { emit: noop, collect: async () => { throw new Error('no context'); } } }, fetch: () => assert.fail('no context') });
  await broken.sender.runReply('t1', { execution: API });
  assert.equal(broken.records(), undefined);
  assert.equal(broken.tab.stored()[0].messages[1].error, 'no context');

  const refused = sending({ storage: seeded(), extra: { persistThreads: async () => ({ saved: false, code: 'busy' }) }, fetch: () => assert.fail('not saved') });
  await refused.sender.runReply('t1', { execution: API });
  assert.equal(refused.tab.thread('t1').messages.length, 1);
  assert.equal('requests' in refused.tab.thread('t1').messages[0], false);
});

test('the counts name every kind of data; no text, key, file name or path is in a record, and no record is in a request', async () => {
  const storage = memStorage({ chatThreads: JSON.stringify([thread('t1', [
    msg('u1', 'user', WORDS, { requests: [record({ id: 'EARLIER' })], attachments: [{ id: 'DOC-1', name: 'FILE.pdf' }, { id: 'i1', name: 'a.png', kind: 'image' }, { id: 'gone', name: 'b.png', kind: 'image' }] }),
    msg('a1', 'assistant', 'reply')], { systemPrompt: 'BE KIND' })]) });
  const r = sending({ storage, fetch: () => answer(), collect: [
    async () => ({ preamble: ['PREFS', 'MEMORY'], counts: { instructions: 1, memory: 4 } }),
    async () => ({ preamble: ['EXCERPT'], attachmentText: { 'DOC-1': 'FILETEXT' }, sources: [{ docId: 'DOC-1' }, { n: 1, docId: 'lib', chunkId: 'c' }, { n: 2, docId: 'lib', chunkId: 'd' }] })] });
  await r.sender.runReply('t1', { mode: 'regenerate', message: r.tab.thread('t1').messages[1], execution: { ...API, model: 'm-1' } });
  const added = r.records().at(-1);
  assert.deepEqual(added.data, { messages: 1, documents: 2, pictures: 1, memory: 4, instructions: 2 }, 'the picture that is no longer stored is not counted');
  assert.equal(r.records().length, 2, 'the earlier record stays');
  const text = JSON.stringify(r.records());
  for (const hidden of [SECRET, WORDS, 'FILE', 'private/v1', 'KIND', 'PIXELS', 'DOC-1']) assert.ok(!text.includes(hidden), hidden);
  const body = r.sent[0].init.body;
  assert.ok(body.includes(WORDS));
  for (const own of ['requests', 'EARLIER', 'acknowledged', '"origin"']) assert.ok(!body.includes(own), own);
  assert.doesNotMatch(JSON.stringify(logged), /EARLIER|acknowledged/, 'no record in the console');
  const typed = {}; createRequestRecorder(typed, { endpoint: API.endpoint, model: 'x' + SECRET, key: SECRET }).open();
  assert.ok(!JSON.stringify(typed).includes(SECRET), 'a key typed as the model name is left out');
});

test('a file whose message is left out of the context is not counted', () => {
  const view = { messages: [msg('u0', 'user', 'old', { excluded: true, attachments: [{ id: 'd0', name: 'x' }] }), msg('u1', 'user', 'new')] };
  assert.deepEqual(countData({ messages: [{ role: 'user', content: 'new' }], view, options: { attachmentText: { d0: 'x' }, sources: [{ docId: 'd0' }] } }), { messages: 1 });
});

const turn = (r, over = {}) => r.sender.runScheduledReply({ id: 'run-1', threadId: 't1', receiver: 'p:rin', individualId: 'i:rin', signal: new AbortController().signal, current: () => true, ...over }, API, { id: 'u1', role: 'user', content: WORDS }, { events: [] });
const turnHost = (receive) => ({ scheduledEvents: () => [], scheduledParticipant: () => ({ individualId: 'i:rin' }), receiveScheduledReply: receive,
  receiverContext: async ({ view }) => ({ view, options: { preamble: [], attachmentText: {}, sources: [] }, items: [{ kind: 'message', text: WORDS, provenance: { messageId: 'u1', audience: 'encounter' } }, { kind: 'memory', text: 'm', provenance: { items: 3 } }] }) });

test('Take turns: a turn is recorded on the prompt before it goes out; a cancelled one leaves nothing', async () => {
  assert.notEqual('p:rin', assistantId('t1'));
  const r = sending({ storage: seeded(), extra: turnHost(async () => ({ ok: true })), fetch: () => answer() });
  await turn(r);
  assert.deepEqual(shape(r.sent[0].stored[0].messages[0].requests), [['unknown', undefined]]);
  assert.deepEqual(shape(r.records()), [['acknowledged', 200]]);
  assert.deepEqual(r.records()[0].data, { messages: 1, memory: 3 });
  const refused = sending({ storage: seeded(), extra: turnHost(async () => ({ ok: true })), fetch: () => refusal(400) });
  assert.equal((await turn(refused)).status, 'failed');
  assert.equal(refused.sent.length, 1, 'a turn is still never sent twice');
  assert.deepEqual(shape(refused.records()), [['acknowledged', 400]]);
  let calls = 0;
  const cancelled = sending({ storage: seeded(), extra: turnHost(async () => ({ ok: true })), fetch: () => assert.fail('cancelled') });
  assert.equal((await turn(cancelled, { current: () => ++calls < 2 })).status, 'cancelled');
  assert.equal(cancelled.records(), undefined);
});

test('a picture service is watched the same way, with the status of its answer', async () => {
  const cfg = { endpoint: 'https://images.example.com/v1', model: 'draw-1', key: SECRET };
  const store = { exclusive: true, rememberKeys: true, vaultSession: { locked: false }, imageProvider: () => JSON.stringify(cfg) };
  for (const [fetch, want] of [[async () => refusal(500), ['acknowledged', 500]], [async () => { throw new TypeError('down'); }, ['unknown', undefined]]]) {
    const prompt = {}, sent = createRequestRecorder(prompt, { kind: 'picture', endpoint: cfg.endpoint, model: cfg.model, data: { messages: 1 } });
    sent.open();
    await assert.rejects(createImageProvider({ store, fetch }).draw({ endpoint: cfg.endpoint, model: cfg.model, prompt: WORDS }, { observe: sent.post }));
    sent.close();
    assert.deepEqual(shape(prompt.requests), [want]);
    assert.equal(prompt.requests[0].origin, 'https://images.example.com');
    assert.ok(!JSON.stringify(prompt).includes(SECRET) && !JSON.stringify(prompt).includes(WORDS));
  }
});

test('concurrency: two tabs that answer the same prompt at once keep both records and both answers', async () => {
  for (let round = 0; round < REPEAT; round++) {
    const storage = seeded(), locks = fakeLocks(), both = Promise.withResolvers(); let waiting = 0;
    const fetch = async () => { if (++waiting === 2) both.resolve(); await both.promise; return answer(); };
    const tabs = [sending({ storage, locks, fetch }), sending({ storage, locks, fetch })];
    await Promise.all(tabs.map((t) => t.sender.runReply('t1', { execution: API })));
    const [stored] = tabs[0].tab.stored();
    assert.deepEqual(shape(stored.messages[0].requests), [['acknowledged', 200], ['acknowledged', 200]]);
    assert.deepEqual(stored.messages.map((m) => m.content), [WORDS, 'fine', 'fine']);
  }
});

test('the words are plain text for every state, and hostile text stays text', () => {
  const words = (over) => Object.fromEntries(requestLines(normalizeRequest(record(over))));
  assert.equal(words().Outcome, 'The receiver answered with status 200.');
  assert.equal(words().Included, '3 messages, 1 document');
  assert.equal(words({ status: 401 }).Outcome, 'The receiver answered with status 401, which is an error.');
  assert.match(words({ state: 'authorized' }).Outcome, /another version/);
  assert.match(words({ copied: true }).Copied, /copied from/);
  assert.equal(words({ model: '<img src=x onerror=1>' }).Model, '<img src=x onerror=1>');
});
