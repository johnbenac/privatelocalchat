import { CONVERSATION_QUEUE_LIMITS, createConversationQueue } from './conversation-queue.mjs';

const refused = message => ({ ok: false, message });

export function createConversationSchedule({ currentThread, getThread, participants, captureExecution, generationBusy, dispatch,
  beforeDispatch, replies = () => [], captureEvents = () => [] }) {
  let armed = null;
  let running = null;
  let runLabels = [];
  const listeners = new Set();
  const notify = () => {
    const state = queue.snapshot();
    if (!state.active && (state.phase === 'finished' || state.phase === 'stopped')) running = null;
    for (const listener of listeners) {
      try { listener(); } catch { /* a display failure cannot change the schedule */ }
    }
  };
  const occurrence = turn => ({ ...turn, id: running.id + '-' + turn.turn });
  const agent = (thread, id) => participants(thread).find(participant => participant.id === id);
  const queue = createConversationQueue({
    onChange: notify,
    beforeDispatch: turn => {
      if (generationBusy()) return { ok: false, code: 'model-busy' };
      const thread = getThread(turn.threadId);
      const binding = running.bindings.get(turn.receiver);
      if (!thread || agent(thread, turn.receiver)?.individualId !== binding.individualId) {
        return { ok: false, code: 'participant-changed' };
      }
      if (binding.execution.kind === 'local' && binding.execution.models?.busy) {
        return { ok: false, code: 'model-busy' };
      }
      return beforeDispatch?.(occurrence(turn), binding.execution) ?? { ok: true };
    },
    dispatch: turn => {
      const binding = running.bindings.get(turn.receiver);
      return dispatch({ ...occurrence(turn), individualId: binding.individualId }, binding.execution, running.prompt, running.events);
    }
  });

  function listParticipants() {
    const thread = currentThread();
    if (!thread || thread.temporary || thread.mind) return [];
    return participants(thread);
  }

  function available() {
    const thread = currentThread();
    return Boolean(thread && !thread.temporary && !thread.mind);
  }

  function captureParticipant(id) {
    const thread = currentThread();
    const selected = listParticipants().find(participant => participant.id === id);
    if (!selected) return refused('Choose a receiving agent in this conversation.');
    const execution = captureExecution();
    if (execution.kind === 'api' && (!execution.endpoint || !execution.model)) {
      return refused('Choose a connected provider and model first.');
    }
    if (execution.kind === 'local' && (!execution.tier || !execution.artifact)) {
      return refused('Choose an available on-device model first.');
    }
    return { ok: true, participant: Object.freeze({
      id, threadId: thread.id, individualId: selected.individualId, label: selected.label, modelLabel: execution.label, execution
    }) };
  }

  function arm({ participants: choices, loops }) {
    const thread = currentThread();
    const state = queue.snapshot();
    if (!thread || thread.temporary || thread.mind) return refused('Open a saved conversation first.');
    if (state.active || state.pending.length) return refused('Finish or stop the current reply sequence first.');
    const { participants: maximum, rounds, turns } = CONVERSATION_QUEUE_LIMITS;
    if (!Array.isArray(choices) || choices.length < 1 || choices.length > maximum
        || !Number.isSafeInteger(loops) || loops < 1 || loops > rounds || choices.length * loops > turns
        || choices.some(choice => choice?.threadId !== thread.id || !choice.execution
          || agent(thread, choice.id)?.individualId !== choice.individualId)
        || new Set(choices.map(choice => choice.id)).size !== choices.length) {
      return refused('Choose distinct agents in this conversation within the turn limit.');
    }
    armed = Object.freeze({ threadId: thread.id, id: crypto.randomUUID(), loops, choices: Object.freeze([...choices]) });
    notify();
    return { ok: true };
  }

  function planFor(thread) { return armed?.threadId === thread.id ? armed : null; }

  function start(plan, prompt) {
    if (armed !== plan) return refused('The reply sequence changed while the prompt was saving.');
    if (!prompt?.id || prompt.role !== 'user') return refused('The saved prompt is missing.');
    const scope = Object.freeze({ run: plan.id, events: Object.freeze(captureEvents(plan.threadId)) });
    const result = queue.start({ threadId: plan.threadId, participants: plan.choices.map(choice => choice.id), rounds: plan.loops });
    if (!result.ok) return refused('The reply sequence is busy.');
    running = { id: plan.id, prompt: structuredClone(prompt), events: scope,
      bindings: new Map(plan.choices.map(choice => [choice.id, choice])) };
    runLabels = plan.choices.map(choice => ({ id: choice.id, label: choice.label }));
    armed = null;
    notify();
    return result;
  }

  function disarm() {
    if (!armed) return false;
    armed = null;
    notify();
    return true;
  }

  function read() {
    const thread = currentThread();
    const state = queue.snapshot();
    const message = ({
      'model-busy': 'The model is busy. Resume when it is available.',
      'participant-changed': 'A selected agent changed. Stop pending replies and choose the agents again.',
      'allowance-uncertain': 'The service did not confirm whether it reserved this reply.',
      'dispatch-uncertain': 'The last reply could not be confirmed. It will not be repeated.'
    })[state.reason];
    return { ...state, scopeId: thread?.id, armed: Boolean(thread && planFor(thread)), message, replies: thread ? replies(thread) : [],
      labels: Object.fromEntries([...listParticipants(), ...runLabels]
        .map(participant => [participant.id, participant.label])) };
  }

  return { available, listParticipants, captureParticipant, arm, read, planFor, start, disarm,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    pause: queue.pause, resume: queue.resume, stopPending: queue.stop, cancelCurrent: queue.cancel };
}
