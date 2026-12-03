// What a receiving individual's request carries under the person's saved sharing policy (chat/context/receiver-policy.mjs), at the provider boundary: the real sender, the real
// composer and host glue, the real policy store and documents gatherer. Synthetic data only.
// REAL: createSender, the event list, the encounters facade and ledger, the composer, createReceiverContext, the policy store and edits, createReceiverDocuments.
// STAND-IN (named, not a browser claim): the DOM (a stub), the provider (window.localModels.generate records exactly the messages array it is handed), storage (a Map), Web Locks.
// A browser cannot make this request through a visible control (no screen asks for a receiver's reply yet, T442), so this is the provider-request evidence and is recorded as a stand-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createEncounters } from '../chat/encounters/encounters.mjs';
import { createEvents } from '../chat/events.mjs';
import { createReceiverContext } from '../chat/context/receiver-context.mjs';
import { messagesForInference } from '../conversation-messages.mjs';
import { memStorage, fakeLocks, thread, msg, coordFor } from './helpers/encounters-env.mjs';
import { memoryBackend } from '../chat/encounters/coordination.mjs';
import * as model from '../chat/threads.mjs';
import { assistantId } from '../chat/encounters/records.mjs';
import { createReceiverPolicyStore, composerPolicy, applyEdit, defaultPolicy, KEY } from '../chat/context/receiver-policy.mjs';
import { createReceiverDocuments } from '../chat/context/receiver-documents.mjs';

const noop = () => {};
const shim = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, clear: () => m.clear(), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
globalThis.localStorage ??= shim(); globalThis.sessionStorage ??= shim();
const stub = () => ({ hidden: true, textContent: '', dataset: {}, style: {}, setAttribute: noop });
globalThis.document ??= { getElementById: stub, querySelectorAll: () => [] };
const { createSender } = await import('../chat/core/sender.mjs');
const provider = [];                       // every messages array the (stand-in) provider was handed
globalThis.window = { localModels: { mode: 'local', ready: true, generate: async (messages, o) => { provider.push(JSON.parse(JSON.stringify(messages))); o?.onFinish?.({ finishReason: 'stop' }); return 'fixed reply'; } }, setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis) };
const CONTINUE = 'Please continue exactly where your previous reply stopped.';

function rig({ threads = [], memory = { enabled: true, items: [{ text: 'likes tea' }] }, prefs = { instructions: 'be brief' }, withComposer = true, policy = null, documents = null, overrides = {} } = {}) {
  const storage = memStorage(); let n = 0;
  const live = threads;
  const writes = []; const raw = storage.setItem; storage.setItem = (k, v) => { writes.push(k); raw(k, v); };
  const enc = createEncounters({ storage, locks: fakeLocks(), watch: ['chatThreads'], coordination: coordFor(storage, memoryBackend(), { freshMs: 10 }), threads: () => live, normalizeThread: model.normalizeThread, newId: () => 'rx' + ++n, showToast: noop, now: () => 5000 });
  enc.init();
  const events = createEvents();
  // the page's collectors, as the assistant, documents and project modules add them (their wording is theirs; this rig only needs them to speak)
  events.on('context:collect', async (t) => ({ preamble: [...(prefs.instructions ? ['PREFS ' + prefs.instructions] : []), ...(memory.enabled && !t.temporary ? ['MEMORY ' + memory.items.map((i) => i.text).join('|')] : [])] }));
  events.on('context:collect', async (t, view) => { const ids = view.messages.flatMap((m) => (m.attachments || []).map((a) => a.id)); return ids.length ? { preamble: ['DOCS'], attachmentText: Object.fromEntries(ids.map((id) => [id, 'text of ' + id])), sources: ids.map((docId) => ({ docId })) } : {}; });
  events.on('context:collect', async (t) => ({ preamble: [t.folderId ? 'Instructions for the "x" project:\nbe kind' : ''] }));
  const messagesView = { renderMessages: noop, schedulePaint: noop, generatingLabel: () => 'x', prep: null };
  const host = { moduleBase: () => new URL('../', import.meta.url).href, events, CONTINUE_PROMPT: CONTINUE, g: {},
    // the parts runReply needs, with stand-ins: a save that is stored (the encounters commit is exercised by its own suites), a thread lookup, the thread model, no DOM
    persistThreads: async () => ({ saved: true }), saveThreads: async () => ({ ok: true }), getThread: (id) => live.find((t) => t.id === id), STATUS: () => model.STATUS, M: () => ({ model }), currentThreadId: () => null,
    messagesView, updateChatAvailability: noop, updateSendButtonDisabled: noop, providerName: () => 'x', modelLabel: () => 'stand-in', provider: { authErrors: 0, config: {} }, updateAuthGuidance: noop, isAuthError: () => false,
    renderThreadList: noop, renderMessages: noop, offline: null, schedulePaint: noop, ...overrides };
  if (withComposer) host.receiverContext = createReceiverContext({ encounters: enc.facade, memory: () => memory, prefs: () => prefs, ...(policy ? { policy } : {}), ...(documents ? { documents } : {}) });
  const sender = createSender(host);
  return { enc, f: enc.facade, sender, host, storage, writes, live };
}


const flat = (messages) => JSON.stringify(messages);
async function world({ memory = { enabled: true, items: [{ text: 'MEMORY-ITEM likes tea' }] }, prefs = { instructions: 'PREF-TEXT be brief' }, docs = {}, threadExtra = {} } = {}) {
  const live = [thread('room', [msg('m1', 'user', 'to everyone'), msg('m2', 'assistant', 'hello'), msg('m3', 'user', 'see the file', { attachments: [{ id: 'docA', name: 'a.txt', kind: 'text' }] }), msg('m4', 'user', 'what now?')], { systemPrompt: 'SYSTEM-PROMPT be a pirate', ...threadExtra })];
  const policyStorage = memStorage(); const policyStore = createReceiverPolicyStore({ storage: policyStorage, locks: fakeLocks() });
  const documents = createReceiverDocuments({ store: { get: async (id) => docs[id] || null } });
  const r = rig({ threads: live, memory, prefs, documents: documents.documents, policy: () => { const s = policyStore.read(); return s.ok ? composerPolicy(s.policy) : {}; } });
  for (const [id, name, ind] of [['p:rin', 'Rin', 'ind:rin'], ['p:sol', 'Sol', 'ind:sol']]) assert.equal((await r.f.registerParticipant({ thread: 'room', id, name, kind: 'agent', individualId: ind })).ok, true);
  const temporary = threadExtra.temporary === true;
  if (!temporary) await r.enc.saveThreads();
  const person = 'p:room:person';
  const recv = async (m, text, audience) => assert.equal((await r.f.receive({ thread: 'room', transcript: true, speaker: person, expression: 'person', modality: 'text', text, role: 'user', audience, occurrence: { source: 'syn', id: m } })).ok, true);
  if (!temporary) { await recv('o1', 'SHOWN-TO-ALL', 'encounter'); await recv('o2', 'ONLY-SOL', ['p:sol']); await recv('o3', 'ONLY-RIN', ['p:rin']); }
  const t = r.live[0];
  if (!temporary) t.messages.push(msg('m5', 'user', 'LEGACY-NORECORD')); // added after the save: the ledger has no record of this line, who it was for or who said it
  const ask = (receiver) => r.sender.buildInferenceMessages(t, t.messages.length, 'new', { receiver });
  return { r, t, ask, policyStore, policyStorage };
}

test('by default a receiver is told nothing personal and no line without a record; a document comes only with the shared line that carried it', async () => {
  const w = await world({ docs: { docA: { id: 'docA', name: 'a.txt', text: 'DOC-A-TEXT' } } });
  const out = flat(await w.ask('p:rin'));
  for (const secret of ['MEMORY-ITEM', 'PREF-TEXT', 'SYSTEM-PROMPT', 'ONLY-SOL']) assert.equal(out.includes(secret), false, secret);
  assert.ok(out.includes('SHOWN-TO-ALL') && out.includes('ONLY-RIN'));
  assert.equal(out.includes('LEGACY-NORECORD'), false, 'a line with no record of who it was for is left out by default');
  assert.ok(out.includes('to everyone'), 'a line the app recorded when it saved the chat is told: it has the default audience of the encounter');
  assert.ok(out.includes('DOC-A-TEXT'), 'the document comes with the line that carried it, which the receiver may hear');
});

test('each saved choice changes the provider request in exactly its own way', async () => {
  const w = await world({ docs: { docA: { id: 'docA', name: 'a.txt', text: 'DOC-A-TEXT' } } });
  const base = flat(await w.ask('p:rin'));
  const cases = [
    [{ kind: 'personal', name: 'memory', value: true }, 'MEMORY-ITEM'], [{ kind: 'personal', name: 'preferences', value: true }, 'PREF-TEXT'], [{ kind: 'personal', name: 'systemPrompt', value: true }, 'SYSTEM-PROMPT'],
    [{ kind: 'legacy', value: 'include' }, 'LEGACY-NORECORD'],
  ];
  for (const [edit, marker] of cases) {
    assert.equal(base.includes(marker), false, 'off by default: ' + marker);
    assert.equal((await w.policyStore.update(edit)).ok, true);
    const on = flat(await w.ask('p:rin'));
    assert.ok(on.includes(marker), 'on after the person says so: ' + marker);
    assert.equal(on.includes('ONLY-SOL'), false, 'nothing for another individual ever appears');
    assert.equal((await w.policyStore.update({ kind: 'reset' })).ok, true);
    assert.equal(flat(await w.ask('p:rin')).includes(marker), false, 'restoring the safe choices takes it away again: ' + marker);
  }
});

test('a document follows its carrying message: told when that line is shared, left out when it is not', async () => {
  const w = await world({ docs: { docA: { id: 'docA', name: 'a.txt', text: 'DOC-A-TEXT' } } });
  const shared = flat(await w.ask('p:rin'));
  assert.ok(shared.includes('DOC-A-TEXT'), 'the carrying message is told, so its document is told');
  const t = w.t; t.messages[2].excluded = true;
  assert.equal(flat(await w.ask('p:rin')).includes('DOC-A-TEXT'), false, 'a message the person took out of the conversation takes its document with it');
});

test('a temporary chat never gives a receiver the person’s memory, even when the saved policy says so', async () => {
  const w = await world({ threadExtra: { temporary: true } });
  assert.equal((await w.policyStore.update({ kind: 'personal', name: 'memory', value: true })).ok, true);
  assert.equal(flat(await w.ask('p:rin')).includes('MEMORY-ITEM'), false);
});

test('kinds of recorded line: leaving one out removes those lines from the request', async () => {
  const w = await world();
  assert.ok(flat(await w.ask('p:rin')).includes('SHOWN-TO-ALL'));
  assert.equal((await w.policyStore.update({ kind: 'standings', value: ['correction'] })).ok, true);
  const out = flat(await w.ask('p:rin'));
  assert.equal(out.includes('SHOWN-TO-ALL'), false, 'only corrections are told now, and there are none');
  assert.equal((await w.policyStore.update({ kind: 'standings', value: null })).ok, true);
  assert.ok(flat(await w.ask('p:rin')).includes('SHOWN-TO-ALL'));
});

test('the provider is handed exactly this request: runReply for a receiver under a saved policy', async () => {
  const w = await world();
  assert.equal((await w.policyStore.update({ kind: 'personal', name: 'preferences', value: true })).ok, true);
  provider.length = 0;
  await w.r.sender.runReply('room', { receiver: 'p:rin' });
  assert.equal(provider.length, 1);
  const sent = flat(provider[0]);
  assert.ok(sent.includes('PREF-TEXT') && sent.includes('SHOWN-TO-ALL') && sent.includes('ONLY-RIN'));
  for (const secret of ['MEMORY-ITEM', 'SYSTEM-PROMPT', 'ONLY-SOL']) assert.equal(sent.includes(secret), false, secret);
});

test('switching local model during a selected receiver’s context read cannot dispatch to the new model', async () => {
  const w = await world();
  const models = window.localModels;
  const context = w.r.host.receiverContext;
  try {
    models.selectedTier = 'first';
    w.r.host.receiverContext = async args => {
      const result = await context(args);
      models.selectedTier = 'second';
      return result;
    };
    provider.length = 0;
    await w.r.sender.runReply('room', { receiver: 'p:rin' });
    assert.equal(provider.length, 0);
    assert.match(w.t.messages.at(-1).error, /on-device model changed/);
  } finally {
    delete models.selectedTier;
  }
});

test('a named reply cannot copy a private sequence answer into the ordinary transcript', async () => {
  const w = await world();
  const stored = await w.r.f.receive({
    thread: 'room', speaker: 'p:rin', expression: 'model', modality: 'text',
    text: 'PRIVATE-SEQUENCE-ANSWER', audience: ['p:rin', 'p:room:person'],
    occurrence: { source: 'plc:conversation-queue', id: 'test-run-1' }
  });
  assert.equal(stored.ok, true);
  assert.ok(flat(await w.ask('p:rin')).includes('PRIVATE-SEQUENCE-ANSWER'));
  provider.length = 0;
  await w.r.sender.runReply('room', { receiver: 'p:rin' });
  assert.equal(provider.length, 0);
  assert.match(w.t.messages.at(-1).error, /scoped sequence reply/);
});

test('an unreadable or newer saved policy falls back to the safe default at the boundary', async () => {
  const w = await world();
  assert.equal((await w.policyStore.update({ kind: 'personal', name: 'memory', value: true })).ok, true);
  w.policyStorage.setItem(KEY, JSON.stringify({ v: 9, personal: { memory: true } }));
  const out = flat(await w.ask('p:rin'));
  assert.equal(out.includes('MEMORY-ITEM'), false, 'a value written by a newer version is not read as a yes');
  w.policyStorage.setItem(KEY, '{broken');
  assert.equal(flat(await w.ask('p:rin')).includes('MEMORY-ITEM'), false);
});

test('the person’s own request (no receiver) is byte-identical whatever the saved receiver policy says', async () => {
  const w = await world();
  const none = await w.r.sender.buildInferenceMessages(w.t, w.t.messages.length, 'new', {});
  for (const edit of [{ kind: 'personal', name: 'memory', value: true }, { kind: 'legacy', value: 'include' }, { kind: 'standings', value: [] }]) assert.equal((await w.policyStore.update(edit)).ok, true);
  assert.deepEqual(await w.r.sender.buildInferenceMessages(w.t, w.t.messages.length, 'new', {}), none);
});

test('the page wiring is the documented one: the saved policy and the documents gatherer reach the receiver context, and the sender explicitly opts into the scoped route', () => {
  const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(page.includes('createReceiverPolicyStore({ storage: appLocal })'));
  assert.ok(page.includes('createReceiverDocuments({ store: vaultDocs })'));
  assert.ok(/const receiverContext = createReceiverContext\(\{ encounters: encounters\.facade, memory: \(\) => assistant\.memory, prefs: \(\) => prefs, documents: receiverDocuments\.documents, packageReports, characterContext,\s*policy:/.test(page));
  assert.ok(/sender = createSender\(\{[\s\S]*?\n\s+receiverContext, scopedReceiverReply, selectedReceiver: privateReports\.selected\s*\n\s*\}\);/.test(page));
});

test('a private feed cannot be read or handed to a model without a scoped reply writer', async () => {
  const w = await world();
  w.r.host.prepareReceiverFeed = () => assert.fail('the feed must not be contacted');
  provider.length = 0;
  const before = flat(w.t.messages);
  assert.deepEqual(await w.r.sender.runReply('room', {receiver:'p:rin', feedId:'private-feed'}),
    {ok:false, code:'feed-reply-scope-unavailable'});
  assert.equal(provider.length, 0);
  assert.equal(flat(w.t.messages), before);
});

test('a failed scoped write is returned without falling back to the shared reply writer', async () => {
  const w = await world();
  const result = {ok:false, code:'scoped-write-refused'};
  w.r.host.scopedReceiverReply = async ({thread: selectedThread, receiver, feedId}) => {
    assert.equal(selectedThread, w.t);
    assert.equal(receiver, 'p:rin');
    assert.equal(feedId, 'private-feed');
    return result;
  };
  provider.length = 0;
  const before = flat(w.t.messages);
  assert.equal(await w.r.sender.runReply('room', {receiver:'p:rin', feedId:'private-feed'}), result);
  assert.equal(provider.length, 0);
  assert.equal(flat(w.t.messages), before);
});

test('an ordinary named reply cannot write a shared answer from admitted feed material', async () => {
  const w = await world();
  const reported = await w.r.f.receive({thread:'room', speaker:'p:room:person', audience:['p:rin'],
    expression:'external', modality:'text', standing:'reported', transcript:false, text:'PRIVATE-FEED-SENTINEL',
    occurrence:{source:'connector:private-feed',id:'report-one'}});
  assert.equal(reported.ok, true);
  assert.ok(flat(await w.ask('p:rin')).includes('PRIVATE-FEED-SENTINEL'));
  assert.ok(!flat(await w.ask('p:sol')).includes('PRIVATE-FEED-SENTINEL'));
  provider.length = 0;
  await w.r.sender.runReply('room', {receiver:'p:rin'});
  assert.equal(provider.length, 0);
  assert.ok(!flat(w.t.messages).includes('PRIVATE-FEED-SENTINEL'));
  await w.r.sender.runReply('room', {receiver:'p:sol'});
  assert.equal(provider.length, 1);
  assert.ok(!flat(provider[0]).includes('PRIVATE-FEED-SENTINEL'));
});

test('a failed prompt save keeps the local-only choice armed for retry', async () => {
  const t = thread('retry-room', [msg('old', 'user', 'Existing message')]);
  const input = {value:'Preserve this local draft', focus:noop};
  let armed = true, saves = 0, scoped = 0;
  const r = rig({ threads:[t], overrides: {
    messageInput:input, getChatState:()=>({ready:true}), currentThread:()=>t, currentThreadId:()=>t.id,
    docsUi:{attachments:{count:()=>0}}, growComposer:noop, persistDraftNow:noop, showToast:noop,
    persistThreads:async()=>({saved:++saves > 1}),
    selectedReceiver:()=>armed ? {receiver:'p:rin',feedId:'private',localOnly:true,consume:()=>{armed=false;}} : null,
    scopedReceiverReply:async ({message})=>{
      scoped += 1;
      assert.equal(message.content,'Preserve this local draft');
      return {ok:true};
    }
  } });
  provider.length = 0;
  const event = {preventDefault:noop};
  await r.sender.handleSendMessage(event);
  assert.equal(input.value,'Preserve this local draft');
  assert.equal(armed,true);
  assert.equal(scoped,0);
  await r.sender.handleSendMessage(event);
  assert.equal(scoped,1);
  assert.equal(provider.length,0);
  assert.equal(armed,false);
});
