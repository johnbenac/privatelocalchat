import assert from 'node:assert/strict';
import test from 'node:test';
import { createConversationSchedule } from '../chat/core/conversation-schedule.mjs';

function harness({ beforeDispatch } = {}) {
  const thread = { id: 'chat' };
  const participants = [
    { id: 'first', individualId: 'one', label: 'First' },
    { id: 'second', individualId: 'two', label: 'Second' }
  ];
  let model = 'model-one';
  const dispatched = [];
  const schedule = createConversationSchedule({
    currentThread: () => thread, getThread: id => id === thread.id ? thread : null,
    participants: () => participants, generationBusy: () => false,
    captureExecution: () => Object.freeze({ kind: 'api', endpoint: 'https://provider.example', model, label: model }),
    beforeDispatch,
    dispatch: async (turn, execution) => { dispatched.push([turn, execution]); return { status: 'completed' }; }
  });
  const choices = [schedule.captureParticipant('first').participant];
  model = 'model-two';
  choices.push(schedule.captureParticipant('second').participant);
  model = 'unrelated-model';
  assert.equal(schedule.arm({ participants: choices, loops: 1 }).ok, true);
  return { schedule, thread, participants, dispatched };
}

async function reaches(schedule, phase) {
  for (let i = 0; i < 50; i++) {
    const state = schedule.read();
    if (state.phase === phase) return state;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail('expected queue phase ' + phase);
}

test('separate model picks stay bound to ordered recipients and allowance sees the same occurrences as dispatch', async () => {
  const allowed = [];
  const { schedule, thread, dispatched } = harness({
    beforeDispatch: (turn, binding) => { allowed.push([turn.id, binding.model]); return { ok: true }; }
  });
  assert.equal(schedule.start(schedule.planFor(thread), { id: 'prompt', role: 'user' }).ok, true);
  await reaches(schedule, 'finished');
  assert.deepEqual(dispatched.map(([turn, binding]) => [turn.receiver, binding.model]),
    [['first', 'model-one'], ['second', 'model-two']]);
  assert.deepEqual(allowed, dispatched.map(([turn, binding]) => [turn.id, binding.model]));
  assert.notEqual(allowed[0][0], allowed[1][0]);
});

test('a reassigned participant pauses the sequence before dispatch', async () => {
  const { schedule, thread, participants, dispatched } = harness();
  participants[0] = { ...participants[0], individualId: 'replacement' };
  assert.equal(schedule.start(schedule.planFor(thread), { id: 'prompt', role: 'user' }).ok, true);
  const state = await reaches(schedule, 'paused');
  assert.equal(state.reason, 'participant-changed');
  assert.equal(dispatched.length, 0);
});

test('allowance retries after pause use one reservation occurrence', async () => {
  let openGate, entered;
  const held = new Promise(resolve => { openGate = resolve; });
  const firstCheck = new Promise(resolve => { entered = resolve; });
  const reserved = new Set();
  const calls = [];
  const { schedule, thread, dispatched } = harness({
    async beforeDispatch(turn) {
      calls.push(turn.id);
      if (calls.length === 1) { entered(); await held; }
      reserved.add(turn.id);
      return { ok: true };
    }
  });
  schedule.start(schedule.planFor(thread), { id: 'prompt', role: 'user' });
  await firstCheck;
  assert.equal(schedule.pause(), true);
  openGate();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(dispatched.length, 0);
  assert.equal(schedule.resume(), true);
  await reaches(schedule, 'finished');
  assert.equal(calls[0], calls[1]);
  assert.equal(reserved.size, 2);
  assert.equal(dispatched.length, 2);
});
