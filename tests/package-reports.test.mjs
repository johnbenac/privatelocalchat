import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCharacterStore, createMemoryStorage, createMemoryLocks } from '../chat/characters/character-store.mjs';
import { createPackageReports } from '../chat/context/package-reports.mjs';
import { createReceiverContext } from '../chat/context/receiver-context.mjs';
import { KEY, composerPolicy, createReceiverPolicyStore, defaultPolicy, serialize } from '../chat/context/receiver-policy.mjs';
import { encounterId } from '../chat/encounters/records.mjs';
import { plainWriteScope } from './helpers/character-write-scope.mjs';

test('scoped retained reports keep separate source identities and stop authorizing a pending request after edits', async () => {
  const storage = createMemoryStorage();
  const store = createCharacterStore({ storage, key: 'characters', locks: createMemoryLocks(),
    runWriteScope: plainWriteScope(storage) });
  const text = readFileSync(new URL('./fixtures/characters/examples/bex.bundle.json', import.meta.url), 'utf8');
  const admit = async (args) => {
    const prepared = await store.prepare({ text, ...args });
    assert.equal(prepared.ok, true, JSON.stringify(prepared));
    const saved = await store.commit(prepared.preparation);
    assert.equal(saved.ok, true, JSON.stringify(saved));
    return saved.individualId;
  };
  const first = await admit();
  await admit();
  const thread = { id: 'chat', messages: [] };
  const receiver = 'p:rin';
  let individualId = 'individual:rin';
  const policyStore = createReceiverPolicyStore({ storage, locks: createMemoryLocks() });
  let useStoredPolicy = false;
  let policy = { handleMap: { ' participant:fixture-guest ': receiver } };
  const context = createReceiverContext({
    packageReports: createPackageReports(store), policy: () => {
      if (!useStoredPolicy) return policy;
      const saved = policyStore.read();
      return { ...composerPolicy(saved.policy), revision: saved.revision ?? 0 };
    },
    encounters: { project: () => ({}), events: () => [], participants: () => [
      { id: receiver, encounter: encounterId(thread.id), individualId }
    ] }
  });
  const compose = (options = {}) => context({ thread, view: thread, receiver, ...options });
  assert.equal((await compose()).items.length, 0, 'surrounding spaces remain part of the handle');
  policy = { handleMap: { 'participant:fixture-guest': 'p:another' } };
  assert.equal((await compose()).items.length, 0, 'a different participant cannot authorize the report');
  policy = { handleMap: { 'participant:fixture-guest': receiver }, standings: ['derived'] };
  const denied = await compose();
  assert.equal(denied.items.length, 0, 'a published derived note cannot bypass its excluded source');
  assert.ok(denied.excluded.some(item => item.reason === 'derived-input-not-permitted'));

  policy = { handleMap: { 'participant:fixture-guest': receiver } };
  const permitted = await compose();
  assert.equal(permitted.items.length, 4);
  assert.equal(new Set(permitted.items.map(item => item.id)).size, 4);
  assert.ok(permitted.items.every(item => item.provenance.authenticated === false
    && item.provenance.authority === 'none'));
  assert.equal(permitted.sourcesCurrent(), true);
  assert.ok(permitted.options.preamble.every(line => line.startsWith('Unverified package report')));
  assert.equal((await compose({ includePackageReports: false })).items.length, 0);
  assert.equal((await compose({ thread: { ...thread, temporary: true } })).items.length, 0);

  policy = { handleMap: {} };
  assert.equal(permitted.sourcesCurrent(), false, 'revoking this handle fences an in-flight request');
  policy = { handleMap: { 'participant:fixture-guest': receiver } };
  individualId = 'individual:changed';
  assert.equal(permitted.sourcesCurrent(), false, 'the recipient binding cannot drift');
  const fromNewBinding = await compose();
  const prepared = await store.prepare({ text, purpose: 'update',
    target: { individualId: first, recordVersion: 1 } });
  assert.equal(prepared.ok, true, JSON.stringify(prepared));
  assert.equal((await store.commit(prepared.preparation)).ok, true);
  assert.equal(fromNewBinding.sourcesCurrent(), false, 'replacing an admitted source fences its old context');

  const handle = 'participant:fixture-guest';
  const legacy = defaultPolicy();
  legacy.handleMap[handle] = receiver;
  storage.setItem(KEY, serialize(legacy));
  useStoredPolicy = true;
  const oldRequest = await compose();
  assert.equal(oldRequest.sourcesCurrent(), true, 'a revision-free format-1 policy is still read');
  assert.equal((await policyStore.update({ kind: 'unhandle', handle })).ok, true);
  assert.equal((await policyStore.update({ kind: 'handle', handle, participant: receiver })).ok, true);
  assert.equal(serialize(policyStore.read().policy), serialize(legacy), 'the person sees the same policy again');
  assert.equal(policyStore.read().revision, 2);
  assert.equal(oldRequest.sourcesCurrent(), false, 'restoring an old mapping does not reauthorize an old request');
  assert.equal((await compose()).sourcesCurrent(), true, 'a new request can use the restored mapping');
});

test('revoking a package handle during asynchronous document hydration prevents the scheduled POST', async t => {
  const { createSender } = await import('../chat/core/sender.mjs');
  const noop = () => {};
  const oldWindow = globalThis.window, oldDocument = globalThis.document;
  globalThis.window = { location: { href: 'http://localhost:18171/' } };
  globalThis.document = { getElementById: () => ({ hidden: true }) };
  t.after(() => { globalThis.window = oldWindow; globalThis.document = oldDocument; });
  const call = t.mock.method(globalThis, 'fetch', () => assert.fail('revoked context reached fetch'));
  const saved = t.mock.fn(() => assert.fail('revoked context reached durable save'));
  const prompt = { id: 'm1', role: 'user', content: 'Synthetic context check' };
  const thread = { id: 't1', messages: [prompt] };
  const wait = Promise.withResolvers(), hydrated = Promise.withResolvers();
  let permitted = true;
  const sender = createSender({
    g: {}, getThread: () => thread, moduleBase: () => new URL('../', import.meta.url).href,
    updateChatAvailability: noop, updateSendButtonDisabled: noop,
    persistThreads: async () => ({ saved: true }), currentThreadId: () => null,
    scheduledEvents: () => [], scheduledParticipant: () => ({ individualId: 'individual:rin' }),
    receiveScheduledReply: saved,
    receiverContext: async ({ view }) => ({
      view, sourcesCurrent: () => permitted,
      items: [
        { text: prompt.content, provenance: { messageId: prompt.id, audience: 'encounter' } },
        { kind: 'report', text: 'synthetic', provenance: { packageRoot: 'sha256:fixture',
          audience: ['named handle'], derivedFrom: ['package-report:fixture'] } }
      ],
      options: { sources: [] }
    }),
    docsUi: { apiMessages(messages) { hydrated.resolve(); return wait.promise.then(() => messages); } }
  });
  const pending = sender.runScheduledReply({ id: 't901', threadId: thread.id, receiver: 'p:rin',
    individualId: 'individual:rin', signal: new AbortController().signal },
  { kind: 'api', endpoint: 'http://localhost:19999/v1', model: 'fixture', format: 'chat-completions' },
  prompt, { events: [] });
  await Promise.race([hydrated.promise, pending.then(result => assert.fail(JSON.stringify(result)))]);
  permitted = false;
  wait.resolve();
  assert.deepEqual(await pending, { status: 'failed', code: 'context-changed' });
  assert.equal(call.mock.callCount(), 0);
  assert.equal(saved.mock.callCount(), 0);
});
