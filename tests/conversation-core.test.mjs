import assert from 'node:assert/strict';
import test from 'node:test';
import { createConversationCore } from '../chat/core/conversation-core.mjs';
import { createConversationInvoker, textInvocationRequest } from '../chat/core/conversation-invoker.mjs';

test('the same composed turn reaches an injected host execution', async () => {
  const calls = [];
  const core = createConversationCore({ invoke: async (messages, invocation) => {
    calls.push({ messages, invocation });
    return { text: 'Four.', finishReason: 'stop' };
  } });
  const thread = { systemPrompt: 'Use short answers.', messages: [
    { role: 'user', content: 'What is two plus two?' }
  ] };
  const execution = { kind: 'api', model: 'selected-model' };
  const context = { preamble: ['Use plain language.'] };
  const result = await core.runTurn(thread, { context, execution });
  assert.deepEqual(calls[0].messages, core.compose(thread, context));
  assert.deepEqual(calls[0].messages, [
    { role: 'system', content: 'Use short answers.\n\nUse plain language.' },
    { role: 'user', content: 'What is two plus two?' }
  ]);
  assert.equal(calls[0].invocation.execution, execution);
  assert.deepEqual(result, { text: 'Four.', finishReason: 'stop' });
});

test('a refused host write drops the staged turn and restores session time', async () => {
  const core = createConversationCore({ invoke: () => assert.fail('no execution during staging') });
  const model = {
    makeMessage: (role, content, props) => ({ role, content, ...props }),
    touch: thread => { thread.updatedAt = 2; }
  };
  const thread = { updatedAt: 1, messages: [{ role: 'user', content: 'Hello' }] };
  const reply = core.openReply({ thread, mode: 'new', model, status: 'pending', streamingStatus: 'streaming' });
  assert.equal(thread.messages[1], reply.message);
  assert.equal(reply.message.status, 'pending');
  const result = await reply.saveStart(async () => ({ saved: false, code: 'version-changed' }));
  assert.equal(result.code, 'version-changed');
  assert.deepEqual(thread, { updatedAt: 1, messages: [{ role: 'user', content: 'Hello' }] });
});

test('continuation keeps the established joining and rollback behavior', async () => {
  const core = createConversationCore({});
  const message = { role: 'assistant', content: 'First sentence.', error: 'retry' };
  const thread = { updatedAt: 1, messages: [message] };
  const reply = core.openReply({
    thread, message, mode: 'continue', status: 'streaming',
    model: { touch: session => { session.updatedAt++; } }
  });
  reply.setText('Second sentence.');
  assert.equal(message.content, 'First sentence. Second sentence.');
  await reply.saveStart(async () => { throw new Error('host unavailable'); });
  assert.deepEqual(message, { role: 'assistant', content: 'First sentence.', error: 'retry' });
  assert.equal(thread.updatedAt, 1);
});


test('the text envelope maps original attempt identity without transporting credentials', () => {
  const messages = [{ role: 'user', content: 'Hello.' }];
  const request = textInvocationRequest({
    attemptId: 'attempt-second', retryOf: 'attempt-first', model: 'selected-model',
    messages, token: 'not part of an invocation'
  });
  assert.deepEqual(request, {
    contract: 'platform/invocation/0', operationId: 'attempt-second', retryOf: 'attempt-first',
    kind: 'text', model: { id: 'selected-model', revision: 'unversioned' },
    mode: 'sync', stream: true, inputs: { messages }, parameters: {}
  });
});


test('the on-device adapter receives the original attempt and retry relation', async () => {
  const observed = [];
  const models = { async generate(messages, options) {
    observed.push(options);
    options.onFinish({ finishReason: 'stop' });
    return messages[0].content;
  } };
  const invoke = createConversationInvoker({ verifyLocalExecution: () => models });
  const result = await invoke([{ role: 'user', content: 'Hello.' }], {
    execution: { kind: 'local', model: 'example' },
    attemptId: 'attempt-second', retryOf: 'attempt-first'
  });
  assert.equal(observed[0].attemptId, 'attempt-second');
  assert.equal(observed[0].retryOf, 'attempt-first');
  assert.deepEqual(result, { text: 'Hello.', finishReason: 'stop' });
});
