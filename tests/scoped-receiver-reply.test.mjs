import test from 'node:test';
import assert from 'node:assert/strict';
import { messagesForInference } from '../conversation-messages.mjs';
import { createReceiverContext } from '../chat/context/receiver-context.mjs';
import { createEncounters } from '../chat/encounters/encounters.mjs';
import { createScopedReceiverReply } from '../chat/encounters/scoped-receiver-reply.mjs';
import { assistantId } from '../chat/encounters/records.mjs';
import { memoryBackend } from '../chat/encounters/coordination.mjs';
import { normalizeThread } from '../chat/threads.mjs';
import { coordFor, fakeLocks, memStorage, msg, thread } from './helpers/encounters-env.mjs';

const selected = 'p:rin', excluded = 'p:sol';
const selectedMarker = 'selected-source-ALBATROSS', excludedMarker = 'other-source-ORCHID';
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

async function harness({ duringGeneration = async () => {}, changeContext = composed => composed,
  duringReceive = async () => {}, watchForWrite = null, shared = null } = {}) {
  const prompt = msg('prompt', 'user', 'What was in the report?');
  const chat = thread('room', [prompt]);
  const storage = shared?.storage ?? memStorage();
  const locks = shared?.locks ?? fakeLocks();
  const backend = shared?.backend ?? memoryBackend();
  const coordination = coordFor(storage, backend, { freshMs: 10 });
  if (watchForWrite) {
    const before = coordination.beforeWrite;
    coordination.beforeWrite = async (phase) => {
      const outcome = await before(phase);
      await watchForWrite();
      return outcome;
    };
  }
  const enc = createEncounters({ storage, locks, watch: ['chatThreads'], coordination, threads: () => [chat],
    normalizeThread, newId: () => crypto.randomUUID(), showToast() {}, now: () => 5000 });
  await enc.init();
  const facade = enc.facade;
  if (!shared) {
    for (const [id, name] of [[selected, 'Rin'], [excluded, 'Sol']]) {
      assert.equal((await facade.registerParticipant({ thread: chat.id, id, name, kind: 'agent', individualId: 'i:' + name })).ok, true);
    }
    for (const [receiver, text] of [[selected, selectedMarker], [excluded, excludedMarker]]) {
      assert.equal((await facade.receive({ thread: chat.id, speaker: assistantId(chat.id), audience: [receiver],
        expression: 'external', modality: 'text', standing: 'reported', text, transcript: false,
        occurrence: { source: 'feed', id: receiver } })).ok, true);
    }
  }
  const requests = [];
  const modelEvents = new EventTarget();
  const model = {
    mode: 'local', ready: true, selectedTier: 'nano',
    state: { load: { state: 'ready', tier: 'nano', info: { modelId: 'nano', runtime: 'wllama/cpu', capabilities: { kind: 'local-cpu' } } } },
    async generate(messages, { onFinish, signal }) {
      requests.push(messages);
      await duringGeneration({ model, modelEvents, signal });
      onFinish({ finishReason: 'stop' });
      return 'The report mentioned ' + selectedMarker;
    },
  };
  const calls = { prepare: 0, receive: 0 };
  let revision = 1;
  const feed = {
    async prepare({ receiver }) {
      calls.prepare++;
      if (receiver !== selected) throw new Error('not approved');
      const selectedRevision = revision;
      return {
        revision: selectedRevision,
        confirm: async () => revision === selectedRevision,
        async withCurrent(fn) {
          if (revision !== selectedRevision) return { ok: false };
          return { ok: true, value: await fn(() => revision === selectedRevision) };
        },
      };
    },
  };
  const receiverContext = createReceiverContext({ encounters: facade });
  const writer = createScopedReceiverReply({
    encounters: { ...facade, async receive(spec, options) {
      calls.receive++;
      await duringReceive({ spec, options, model, modelEvents });
      return facade.receive(spec, options);
    } },
    receiverFeed: feed, receiverContext: async (input) => changeContext(await receiverContext(input)),
    models: () => model, modelEvents,
  });
  const send = (options = {}) => writer({ thread: chat, receiver: selected, feedId: 'feed-1', mode: 'new', message: prompt, ...options });
  const ledger = () => facade.events({ thread: chat.id });
  const replies = () => ledger().filter(event => event.occ.source === 'plc:scoped-receiver-reply');
  return { send, replies, ledger, requests, calls, chat, prompt, model, modelEvents, receiverContext, facade,
    shared: { storage, locks, backend }, revoke: () => { revision++; } };
}

test('an approved answer has exact local attribution and is excluded with its report from a later same-chat request', async () => {
  const h = await harness();
  const outcome = await h.send();
  assert.deepEqual(outcome, { ok: true, thread: h.chat.id, receiver: selected, eventId: h.replies()[0]?.id, duplicate: false });
  assert.equal(h.requests.length, 1);
  assert.match(JSON.stringify(h.requests[0]), new RegExp(selectedMarker));
  assert.ok(!JSON.stringify(h.requests[0]).includes(excludedMarker));
  assert.equal(h.chat.messages.length, 1, 'no reply entered the shared transcript');
  const answer = h.replies()[0];
  assert.match(answer.content.text, new RegExp(selectedMarker));
  assert.deepEqual(answer.audience, { scope: 'list', participants: [selected] });
  assert.equal(answer.observed, false);
  assert.equal(answer.inTranscript, false);
  assert.equal(answer.speaker, assistantId(h.chat.id), 'model answer does not impersonate its recipient');
  assert.deepEqual(new Set(answer.derivedFrom), new Set(h.ledger().filter(e => e.message === h.prompt.id || e.content?.text === selectedMarker).map(e => e.id)));

  const later = await h.receiverContext({ thread: h.chat, view: h.chat, receiver: excluded });
  const outside = JSON.stringify(messagesForInference(later.view, later.options));
  assert.ok(!outside.includes(selectedMarker) && !outside.includes(answer.content.text), 'the excluded recipient sees neither report nor answer');
  assert.match(outside, new RegExp(excludedMarker));
  assert.ok(later.excluded.some(item => item.id === answer.id && item.reason === 'audience'));
});

test('wrong, unsupported and excluded recipients fail before inference or writing', async () => {
  const h = await harness();
  assert.equal((await h.send({ receiver: 'p:missing' })).code, 'unknown-receiver');
  assert.equal((await h.send({ receiver: excluded })).code, 'feed-unavailable');
  assert.equal((await h.send({ mode: 'retry' })).code, 'unsupported-reply');
  assert.deepEqual(h.requests, []);
  assert.equal(h.calls.receive, 0);
});

test('the exact model messages cannot carry an unbound extra preamble', async () => {
  const h = await harness({ changeContext: composed => {
    composed.options.preamble.push('an unbound source');
    return composed;
  } });
  assert.equal((await h.send()).code, 'provenance-unavailable');
  assert.deepEqual(h.requests, []);
  assert.equal(h.calls.receive, 0);
});

test('stopping after inference begins publishes nothing even if the generator returns a result', async () => {
  const controller = new AbortController();
  const h = await harness({ duringGeneration: async () => controller.abort() });
  assert.equal((await h.send({ signal: controller.signal })).code, 'cancelled');
  assert.equal(h.requests.length, 1);
  assert.equal(h.calls.receive, 0);
  assert.deepEqual(h.replies(), []);
});

test('changing model away and back during an attempt invalidates the exact binding', async () => {
  const h = await harness({ duringGeneration: async ({ model, modelEvents }) => {
    model.selectedTier = 'mini';
    modelEvents.dispatchEvent(new Event('local-model-state'));
    model.selectedTier = 'nano';
    modelEvents.dispatchEvent(new Event('local-model-state'));
  } });
  assert.equal((await h.send()).code, 'local-model-changed');
  assert.equal(h.requests.length, 1);
  assert.equal(h.calls.receive, 0);
});

test('a model change while the scoped writer is pending cannot be stored', async () => {
  const h = await harness({ duringReceive: async ({ model }) => { model.mode = 'api'; } });
  assert.equal((await h.send()).code, 'authority');
  assert.equal(h.requests.length, 1);
  assert.equal(h.calls.receive, 1);
  assert.deepEqual(h.replies(), []);
});

test('concurrent duplicate and completed duplicate create one event and use the model once', async () => {
  const entered = deferred(), release = deferred();
  const h = await harness({ duringGeneration: async () => { entered.resolve(); await release.promise; } });
  const first = h.send();
  await entered.promise;
  assert.equal((await h.send()).code, 'busy');
  release.resolve();
  const stored = await first;
  const duplicate = await h.send();
  assert.ok(stored.ok && duplicate.ok);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.eventId, stored.eventId);
  assert.equal(h.requests.length, 1);
  assert.equal(h.replies().length, 1);
});

test('four independent tab writers race for twenty rounds and record one scoped event each time', { timeout: 30000 }, async () => {
  for (let round = 0; round < 20; round++) {
    const first = await harness();
    const others = await Promise.all(Array.from({ length: 3 }, () => harness({ shared: first.shared })));
    const all = [first, ...others];
    const replies = await Promise.all(all.map(h => h.send()));
    assert.ok(replies.every(result => result.ok), JSON.stringify(replies));
    assert.equal(new Set(replies.map(r => r.eventId)).size, 1);
    assert.equal(first.replies().length, 1);
    assert.deepEqual(first.replies()[0].audience.participants, [selected]);
    assert.ok(all.every(h => h.chat.messages.length === 1));
  }
});

test('cancellation at write-ahead leaves no reply even after the durable guard is entered', async () => {
  let armed = false;
  const controller = new AbortController();
  const h = await harness({ watchForWrite: async () => { if (armed) controller.abort(); } });
  armed = true;
  const reply = await h.send({ signal: controller.signal });
  assert.equal(reply.code, 'authority');
  assert.equal(h.requests.length, 1);
  assert.equal(h.calls.receive, 1);
  assert.deepEqual(h.replies(), []);
});

test('revocation while the model is producing an answer prevents publication', async () => {
  let revoke;
  const h = await harness({ duringGeneration: async () => revoke() });
  revoke = h.revoke;
  assert.equal((await h.send()).code, 'feed-changed');
  assert.equal(h.requests.length, 1);
  assert.equal(h.calls.receive, 0);
  assert.deepEqual(h.replies(), []);
});

test('a source corrected during inference is still stored historically but cannot publish the stale answer', async () => {
  let applyCorrection;
  const h = await harness({ duringGeneration: async () => applyCorrection() });
  const original = h.ledger().find(e => e.content?.text === selectedMarker);
  applyCorrection = async () => {
    const corrected = await h.facade.receive({
      thread: h.chat.id, speaker: original.speaker, audience: [selected], expression: 'external',
      modality: 'text', standing: 'reported', text: 'Replacement fact', corrects: original.id,
      occurrence: { source: 'feed', id: 'replacement' },
    });
    assert.equal(corrected.ok, true);
  };
  assert.equal((await h.send()).code, 'provenance-unavailable');
  assert.ok(h.ledger().some(e => e.id === original.id));
  assert.deepEqual(h.replies(), []);
});

test('a correction that lands before the ledger lock prevents publication at the durable fence', async () => {
  let applyCorrection;
  const h = await harness({ duringReceive: async () => applyCorrection() });
  const original = h.ledger().find(e => e.content?.text === selectedMarker);
  applyCorrection = async () => {
    const corrected = await h.facade.receive({
      thread: h.chat.id, speaker: original.speaker, audience: [selected], expression: 'external',
      modality: 'text', standing: 'reported', text: 'Late replacement', supersedes: original.id,
      occurrence: { source: 'feed', id: 'replacement-after-confirm' },
    });
    assert.equal(corrected.ok, true);
  };
  assert.equal((await h.send()).code, 'authority');
  assert.ok(h.ledger().some(e => e.id === original.id));
  assert.deepEqual(h.replies(), []);
});
