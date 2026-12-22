import assert from 'node:assert/strict';
import test from 'node:test';
import { createSender } from '../chat/core/sender.mjs';

test('a prepared profile that moves during API document hydration never reaches fetch', async t => {
  const noop = () => {};
  const stop = { hidden: true };
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  globalThis.window = { location: { href: 'http://localhost:18171/' } };
  globalThis.document = { getElementById: () => stop };
  t.after(() => {
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  });
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('A stale dispatch must never reach fetch'));
  const receive = t.mock.fn(() => assert.fail('A stale dispatch must not save a receipt'));
  const prompt = { id: 'm1', role: 'user', content: 'Synthetic prepared prompt' };
  const thread = { id: 't1', messages: [prompt] };
  const receiver = 'p:prepared';
  const g = {};
  const hydrated = Promise.withResolvers();
  const started = Promise.withResolvers();
  let current = true;
  const sender = createSender({
    g, getThread: () => thread,
    moduleBase: () => new URL('../', import.meta.url).href,
    updateChatAvailability: noop, updateSendButtonDisabled: noop,
    persistThreads: async () => ({ saved: true }), currentThreadId: () => null,
    scheduledEvents: () => [], scheduledParticipant: () => ({ individualId: 'individual:bex' }),
    receiveScheduledReply: receive,
    receiverContext: async ({ view }) => ({
      view, items: [{ text: prompt.content, provenance: { messageId: prompt.id, audience: 'encounter' } }],
      options: { sources: [] }
    }),
    docsUi: {
      apiMessages(messages) {
        started.resolve();
        return hydrated.promise.then(() => messages);
      }
    }
  });
  const signal = new AbortController().signal;
  const binding = { kind: 'api', endpoint: 'http://localhost:19999/v1', model: 'fixture', format: 'chat-completions' };
  const reply = sender.runScheduledReply({ id: 'test-1', threadId: thread.id, receiver,
    individualId: 'individual:bex', signal, current: () => current }, binding, prompt, { events: [] });
  await Promise.race([started.promise, reply.then(result => assert.fail(JSON.stringify(result)))]);
  current = false;
  hydrated.resolve();
  assert.deepEqual(await reply, { status: 'cancelled' });
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(receive.mock.callCount(), 0);
  assert.equal(g.gen, null);
  assert.equal(g.busy, false);
  assert.equal(stop.hidden, true);
});
