import test from 'node:test';
import assert from 'node:assert/strict';
import { CONVERSATION_QUEUE_LIMITS, createConversationQueue } from '../chat/core/conversation-queue.mjs';

const done = { status: 'completed' };
const allowed = { ok: true };
const plan = Object.freeze({ threadId: 'thread', participants: Object.freeze(['one', 'two']) });
const outcomes = queue => queue.snapshot().outcomes.map(item => [item.receiver, item.status, item.stage]);
const start = queue => assert.deepEqual(queue.start(plan), { ok: true });

test('queues only explicit distinct receivers and rejects out-of-bounds plans whole', async () => {
  const expected = CONVERSATION_QUEUE_LIMITS;
  const participants = Array.from({ length: expected.participants }, (_, i) => 'recipient-' + i);
  const queue = createConversationQueue({ dispatch() { assert.fail('invalid plans never dispatch'); } });
  for (const bad of [
    null, { ...plan, threadId: '' }, { ...plan, participants: [] },
    { ...plan, participants: ['one', 'one'] }, { ...plan, participants: ['one', , 'two'] },
    { ...plan, participants: [...participants, 'extra'] }, { ...plan, rounds: 1.5 },
    { ...plan, rounds: expected.rounds + 1 }, { ...plan, participants, rounds: 2 }
  ]) assert.deepEqual(queue.start(bad), { ok: false, code: 'invalid-plan' });
  assert.deepEqual((await queue.settled()).pending, []);
  assert.equal(queue.snapshot().phase, 'idle');
});

test('copies the order and loop limits before dispatch and exposes immutable snapshots', async () => {
  const picked = ['two', 'one', 'three'];
  const seen = [];
  const queue = createConversationQueue({
    beforeDispatch(attempt) { seen.push(['allowance', attempt.receiver, attempt.round]); return allowed; },
    dispatch(attempt) {
      assert.ok(Object.isFrozen(attempt));
      seen.push(['dispatch', attempt.receiver, attempt.round]);
      return done;
    }
  });
  assert.deepEqual(queue.start({ threadId: 'thread', participants: picked, rounds: 3 }), { ok: true });
  picked.splice(0, 3, 'unexpected');
  const snapshot = queue.snapshot();
  assert.ok(Object.isFrozen(snapshot) && Object.isFrozen(snapshot.pending) && Object.isFrozen(snapshot.pending[0]));
  const settled = await queue.settled();
  assert.equal(settled.phase, 'finished');
  assert.deepEqual(seen, [1, 2, 3].flatMap(round => ['two', 'one', 'three'].flatMap(id =>
    [['allowance', id, round], ['dispatch', id, round]])));
  assert.deepEqual(settled.outcomes.map(item => item.turn), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(new Set(settled.outcomes.map(item => item.id)).size, 9);
  assert.ok(settled.outcomes.every(item => Object.isFrozen(item) && item.threadId === 'thread'));
});

test('pause leaves a dispatched attempt alone and resume starts the next pending turn', async () => {
  const first = Promise.withResolvers(), entered = Promise.withResolvers();
  const queue = createConversationQueue({ async dispatch(attempt) {
    if (attempt.receiver === 'two') return done;
    entered.resolve(attempt);
    await first.promise;
    return done;
  } });
  start(queue);
  const attempt = await entered.promise;
  assert.equal(queue.pause(), true);
  assert.equal(attempt.signal.aborted, false);
  first.resolve();
  assert.equal((await queue.settled()).phase, 'paused');
  assert.deepEqual(outcomes(queue), [['one', 'completed', 'dispatch']]);
  assert.equal(queue.resume(), true);
  assert.equal((await queue.settled()).phase, 'finished');
  assert.deepEqual(outcomes(queue), [['one', 'completed', 'dispatch'], ['two', 'completed', 'dispatch']]);
});

test('pause during an allowance avoids dispatch and resume checks the same turn again', async () => {
  const preflight = Promise.withResolvers(), entered = Promise.withResolvers();
  const checked = [], sent = [];
  const queue = createConversationQueue({
    beforeDispatch(attempt) {
      checked.push(attempt.receiver);
      if (checked.length > 1) return allowed;
      entered.resolve();
      return preflight.promise;
    },
    dispatch(attempt) { sent.push(attempt.receiver); return done; }
  });
  start(queue);
  await entered.promise;
  queue.pause();
  preflight.resolve(allowed);
  await queue.settled();
  assert.deepEqual(sent, []);
  assert.deepEqual(queue.snapshot().pending.map(turn => turn.receiver), ['one', 'two']);
  queue.resume();
  await queue.settled();
  assert.deepEqual(checked, ['one', 'one', 'two']);
  assert.deepEqual(sent, ['one', 'two']);
});

test('stop clears pending work and the dispatched attempt reports its eventual outcome', async () => {
  const final = Promise.withResolvers(), entered = Promise.withResolvers();
  const queue = createConversationQueue({ dispatch(attempt) { entered.resolve(attempt); return final.promise; } });
  start(queue);
  const attempt = await entered.promise;
  assert.equal(queue.stop(), true);
  assert.equal(queue.snapshot().phase, 'stopped');
  assert.deepEqual(queue.snapshot().pending, []);
  assert.equal(queue.snapshot().active.id, attempt.id);
  assert.equal(attempt.signal.aborted, false);
  assert.equal(queue.start(plan).code, 'queue-busy');
  final.resolve({ status: 'failed', code: 'local-model' });
  assert.equal((await queue.settled()).phase, 'stopped');
  assert.deepEqual(outcomes(queue), [['one', 'failed', 'dispatch']]);
  assert.equal(queue.snapshot().active, null);
});

test('stop while awaiting allowance makes no dispatch, even if the allowance later succeeds', async () => {
  const preflight = Promise.withResolvers(), entered = Promise.withResolvers();
  const queue = createConversationQueue({
    beforeDispatch(attempt) { entered.resolve(attempt); return preflight.promise; },
    dispatch() { assert.fail('stopped allowance must never dispatch'); }
  });
  start(queue);
  const attempt = await entered.promise;
  assert.equal(queue.stop(), true);
  assert.equal(attempt.signal.aborted, true);
  preflight.resolve(allowed);
  assert.equal((await queue.settled()).phase, 'stopped');
  assert.deepEqual(queue.snapshot().outcomes, []);
});

test('cancel while awaiting allowance is nonreentrant for observers and skips the one active attempt', async () => {
  const checked = [], sent = [];
  let observerDepth = 0, observed = false;
  let queue;
  queue = createConversationQueue({
    onChange(view) {
      assert.equal(++observerDepth, 1);
      if (view.active?.stage === 'allowance' && view.active.receiver === 'one' && !view.active.cancelRequested) {
        observed = true;
        assert.equal(queue.cancel(view.active.id), true);
        assert.equal(queue.cancel(view.active.id), false);
      }
      observerDepth--;
    },
    beforeDispatch(attempt) {
      checked.push(attempt.receiver);
      if (attempt.receiver === 'two') return allowed;
      return new Promise(resolve => attempt.signal.addEventListener('abort', () => resolve(allowed), { once: true }));
    },
    dispatch(attempt) { sent.push(attempt.receiver); return done; }
  });
  start(queue);
  await queue.settled();
  assert.equal(observed, true);
  assert.equal(observerDepth, 0);
  assert.deepEqual(checked, ['one', 'two']);
  assert.deepEqual(sent, ['two']);
  assert.deepEqual(outcomes(queue), [['one', 'cancelled', 'allowance'], ['two', 'completed', 'dispatch']]);
});

test('cancel is exact and only the dispatched adapter can confirm cancellation', async () => {
  for (const status of ['completed', 'cancelled', 'uncertain']) {
    const entered = Promise.withResolvers(), final = Promise.withResolvers();
    const queue = createConversationQueue({ async dispatch(attempt) {
      if (attempt.receiver === 'two') return done;
      entered.resolve(attempt);
      return final.promise;
    } });
    start(queue);
    const attempt = await entered.promise;
    assert.equal(queue.cancel('some-other-attempt'), false);
    assert.equal(queue.cancel(attempt.id), true);
    assert.equal(attempt.signal.aborted, true);
    assert.equal(queue.snapshot().active.cancelRequested, true);
    assert.deepEqual(queue.snapshot().outcomes, []);
    final.resolve({ status });
    await queue.settled();
    assert.equal(queue.snapshot().outcomes[0].status, status);
    assert.equal(queue.snapshot().phase, status === 'uncertain' ? 'paused' : 'finished');
    assert.equal(queue.cancel(attempt.id), false);
  }
});

test('explicit allowance contention or refusal pauses with pending work and never starts the adapter', async () => {
  for (const code of ['resource-busy', 'allowance-exhausted']) {
    let permit = false;
    const sent = [];
    const queue = createConversationQueue({
      beforeDispatch: () => permit ? allowed : { ok: false, code },
      dispatch(attempt) { sent.push(attempt.receiver); return done; }
    });
    start(queue);
    assert.equal((await queue.settled()).phase, 'paused');
    assert.equal(queue.snapshot().reason, code);
    assert.deepEqual(sent, []);
    assert.deepEqual(queue.snapshot().pending.map(turn => turn.receiver), ['one', 'two']);
    permit = true;
    queue.resume();
    await queue.settled();
    assert.deepEqual(sent, ['one', 'two']);
  }
});

test('uncertain allowance is distinct from dispatch failure and never retried on resume', async () => {
  for (const thrown of [false, true]) {
    const allowedFor = [], sent = [];
    const queue = createConversationQueue({
      beforeDispatch(attempt) {
        allowedFor.push(attempt.receiver);
        if (attempt.receiver === 'two') return allowed;
        if (thrown) throw new Error('unavailable response');
        return { status: 'uncertain', code: 'allowance-unconfirmed' };
      },
      dispatch(attempt) { sent.push(attempt.receiver); return done; }
    });
    start(queue);
    assert.equal((await queue.settled()).phase, 'paused');
    assert.equal(queue.snapshot().reason, 'allowance-uncertain');
    assert.deepEqual(outcomes(queue), [['one', 'uncertain', 'allowance']]);
    assert.deepEqual(sent, []);
    queue.resume();
    await queue.settled();
    assert.deepEqual(allowedFor, ['one', 'two']);
    assert.deepEqual(sent, ['two']);
  }
});

test('known failure leaves later receivers runnable and thrown dispatch preserves uncertainty', async () => {
  const queue = createConversationQueue({ dispatch(attempt) {
    if (attempt.receiver === 'one') return { status: 'failed', code: 'adapter-refused' };
    if (attempt.receiver === 'two') throw new Error('connection lost');
    return done;
  } });
  assert.equal(queue.start({ ...plan, participants: ['one', 'two', 'three'] }).ok, true);
  const paused = await queue.settled();
  assert.equal(paused.reason, 'dispatch-uncertain');
  assert.deepEqual(outcomes(queue), [['one', 'failed', 'dispatch'], ['two', 'uncertain', 'dispatch']]);
  assert.deepEqual(paused.pending.map(item => item.receiver), ['three']);
  queue.resume();
  assert.equal((await queue.settled()).outcomes.at(-1).status, 'completed');
});

test('parallel starts never overlap dispatch or acknowledge a duplicate in 20 runs', async () => {
  for (let repeat = 0; repeat < 20; repeat++) {
    let busy = 0;
    const queue = createConversationQueue({ async dispatch() {
      assert.equal(++busy, 1);
      try { await Promise.resolve(); return done; }
      finally { busy--; }
    } });
    const starts = await Promise.all(Array.from({ length: 8 }, async () => queue.start(plan)));
    assert.equal(starts.filter(item => item.ok).length, 1);
    assert.equal(starts.filter(item => item.code === 'queue-busy').length, 7);
    const result = await queue.settled();
    assert.equal(result.phase, 'finished');
    assert.deepEqual(result.outcomes.map(item => item.receiver), ['one', 'two']);
    assert.equal(new Set(result.outcomes.map(item => item.id)).size, 2);
  }
});
