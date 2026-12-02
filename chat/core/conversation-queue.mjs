// A volatile, explicitly ordered conversation queue. The host owns the
// immutable runtime bindings, scope, receipts and any service reservations.
export const CONVERSATION_QUEUE_LIMITS = Object.freeze({ participants: 8, rounds: 3, turns: 12 });

const idText = value => typeof value === 'string' && value.length <= 300 && Boolean(value.trim())
  && !/[\u0000-\u001f\u007f]/.test(value);
const codeText = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value) ? value : undefined;
const outcomes = new Set(['completed', 'failed', 'uncertain', 'cancelled']);
const refusal = code => ({ ok: false, code });

export function createConversationQueue({ beforeDispatch = () => ({ ok: true }), dispatch, onChange } = {}) {
  if (typeof dispatch !== 'function' || typeof beforeDispatch !== 'function') {
    throw new TypeError('A conversation queue needs a dispatch function and an allowance check.');
  }

  let phase = 'idle', threadId = null, reason = null, pending = [], history = [], active = null;
  let run = 0, serial = 0, pump = null, notifying = false;

  function snapshot() {
    const activeView = active && Object.freeze({
      ...active.turn, id: active.id, stage: active.stage, cancelRequested: active.cancelRequested
    });
    return Object.freeze({
      phase, threadId, reason, active: activeView,
      pending: Object.freeze([...pending]), outcomes: Object.freeze([...history])
    });
  }

  function notify() {
    if (notifying || typeof onChange !== 'function') return;
    notifying = true;
    queueMicrotask(() => {
      notifying = false;
      try { onChange(snapshot()); } catch { /* an observer cannot change the outcome of a run */ }
    });
  }

  function record(item, status, code) {
    history.push(Object.freeze({ ...item.turn, id: item.id, stage: item.stage, status, ...(code ? { code } : {}) }));
    if (status === 'uncertain' && phase !== 'stopped') {
      phase = 'paused';
      reason = item.stage === 'allowance' ? 'allowance-uncertain' : 'dispatch-uncertain';
    }
  }

  async function perform() {
    while (phase === 'running' && pending.length) {
      const turn = pending[0];
      const item = {
        id: 'conversation-' + run + '-' + ++serial, turn, stage: 'allowance',
        controller: new AbortController(), cancelRequested: false
      };
      active = item;
      const attempt = Object.freeze({ ...turn, id: item.id, signal: item.controller.signal });
      notify();
      let allowed;
      try { allowed = await beforeDispatch(attempt); }
      catch { allowed = { status: 'uncertain', code: 'allowance-unavailable' }; }
      const code = codeText(allowed?.code);

      if (allowed?.status === 'uncertain' || (allowed?.ok !== true && allowed?.ok !== false)) {
        if (pending[0] === turn) pending.shift();
        record(item, 'uncertain', code ?? 'allowance-unavailable');
      } else if (item.cancelRequested) {
        if (pending[0] === turn) pending.shift();
        record(item, 'cancelled', 'not-dispatched');
      } else if (phase === 'running' && pending[0] === turn) {
        if (!allowed.ok) {
          phase = 'paused';
          reason = code ?? 'allowance-refused';
        } else {
          pending.shift();
          item.stage = 'dispatch';
          let result;
          try {
            const response = dispatch(attempt);
            notify();
            result = await response;
          } catch { result = { status: 'uncertain', code: 'dispatch-unconfirmed' }; }
          // An abort request alone cannot prove the supplier did or did not
          // complete a send. Only the adapter can report its final outcome.
          const status = outcomes.has(result?.status) ? result.status : 'uncertain';
          record(item, status, codeText(result?.code) ?? (status === 'uncertain' ? 'dispatch-unconfirmed' : undefined));
        }
      }
      active = null;
      if (phase === 'running' && !pending.length) phase = 'finished';
      notify();
    }
  }

  function advance() {
    if (pump || phase !== 'running' || !pending.length) return;
    pump = Promise.resolve().then(perform).finally(() => {
      pump = null;
      advance();
    });
  }

  function start(plan) {
    const { threadId: thread, participants, rounds = 1 } = plan ?? {};
    if (active || pump || (phase !== 'idle' && phase !== 'finished' && phase !== 'stopped')) {
      return refusal('queue-busy');
    }
    if (!idText(thread) || !Array.isArray(participants) || !participants.length
        || participants.length > CONVERSATION_QUEUE_LIMITS.participants
        || !Array.from(participants).every(idText) || new Set(participants).size !== participants.length
        || !Number.isSafeInteger(rounds) || rounds < 1 || rounds > CONVERSATION_QUEUE_LIMITS.rounds
        || participants.length * rounds > CONVERSATION_QUEUE_LIMITS.turns) return refusal('invalid-plan');

    threadId = thread;
    pending = Array.from({ length: rounds }, (_, index) =>
      participants.map((receiver, offset) => Object.freeze({
        threadId, receiver, turn: index * participants.length + offset + 1, round: index + 1
      }))).flat();
    history = [];
    phase = 'running';
    reason = null;
    run++;
    notify();
    advance();
    return { ok: true };
  }

  function pause() {
    if (phase !== 'running') return false;
    phase = 'paused';
    reason = 'paused';
    notify();
    return true;
  }

  function resume() {
    if (phase !== 'paused') return false;
    phase = pending.length || active ? 'running' : 'finished';
    reason = null;
    notify();
    advance();
    return true;
  }

  function stop() {
    if (phase !== 'running' && phase !== 'paused') return false;
    phase = 'stopped';
    reason = null;
    pending = [];
    // A still-pending allowance can be interrupted. A dispatched attempt is
    // distinct and is left to finish unless the person explicitly cancels it.
    if (active?.stage === 'allowance') active.controller.abort();
    notify();
    return true;
  }

  function cancel(id) {
    if (!active || active.id !== id || active.cancelRequested) return false;
    active.cancelRequested = true;
    active.controller.abort();
    notify();
    return true;
  }

  async function settled() {
    while (pump) await pump;
    return snapshot();
  }

  return { start, pause, resume, stop, cancel, snapshot, settled };
}
