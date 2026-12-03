import { validateExperienceMailboxPair } from './experience-mailbox-client.mjs';

const refuse = code => Object.assign(new Error('Experience exchange: ' + code), { code });

function unwrap(result) {
  if (!result?.ok) throw refuse(result?.code || 'local-write-unconfirmed');
  return result.result;
}

// No automatic poll or decision. Preview reads one exact candidate. A local
// commit must settle before the bridge can attest or advance the service cursor.
export function createExperienceExchangeReceiver({ bridge, store, scope, guard = () => true }) {
  const previews = new WeakMap();
  let running = false;

  function current() {
    if (!guard()) throw refuse('receiver-approval-changed');
  }

  async function exclusive(run) {
    if (running) throw refuse('receiver-busy');
    running = true;
    try { current(); return await run(); }
    finally { running = false; }
  }

  async function confirmPending(pending) {
    const { entry, receipt, previous } = pending;
    const pair = { entry, receipt };
    await validateExperienceMailboxPair(pair, scope);
    current();
    let outcome = await bridge.reconcile(pair);
    let decision = pending.decision;
    if (outcome.kind === 'receiver-outcome-unconfirmed') {
      if (decision === 'accepted') {
        try { await bridge.read(pair, previous ? { previous } : {}); }
        catch (error) {
          if (error.code !== 'artifact-withdrawn') throw error;
          unwrap(await store.withdrawPending(receipt));
          decision = 'withdrawn';
        }
      }
      current();
      try { outcome = await bridge.admit(pair, { decision }); }
      catch (error) {
        if (error.code !== 'artifact-withdrawn' || decision === 'withdrawn') throw error;
        current();
        unwrap(await store.withdrawPending(receipt));
        decision = 'withdrawn';
        current();
        outcome = await bridge.admit(pair, { decision });
      }
    }
    if (outcome.kind !== 'receiver-decision' || outcome.decision !== decision ||
        outcome.operationId !== receipt.operationId || outcome.fingerprint !== receipt.fingerprint ||
        outcome.position !== receipt.position) throw refuse('receiver-outcome-conflict');
    current();
    const checkpoint = await bridge.checkpoint(pair);
    current();
    return unwrap(await store.confirm({ receipt, outcome, checkpoint }));
  }

  return Object.freeze({
    preview: () => exclusive(async () => {
      const local = unwrap(await store.read());
      if (local.pending) return { kind: 'pending' };
      let page;
      try { page = await bridge.open({ checkpoint: local.checkpoint }); }
      catch (error) {
        if (!['cursor-too-old', 'receiver-outcome-unconfirmed'].includes(error.code)) throw error;
        // A remote checkpoint is not proof that this installation kept the
        // corresponding local effect. Keep both sides untouched for review.
        const snapshot = await bridge.resnapshot();
        if (snapshot.checkpoint !== local.checkpoint.position) throw refuse('checkpoint-diverged');
        throw refuse('cursor-recovery-required');
      }
      const pair = page.entries[0];
      if (!pair) return { kind: 'empty' };
      await validateExperienceMailboxPair(pair, scope);
      const { entry, receipt } = pair;
      if (receipt.position !== local.checkpoint.position + 1) throw refuse('out-of-order');
      const prior = await bridge.reconcile(pair);
      if (prior.kind !== 'receiver-outcome-unconfirmed') throw refuse('checkpoint-diverged');
      let report = null;
      let bytes = null;
      let unavailable = entry.kind === 'tombstone';
      const previous = local.frontiers?.find(item => item.id === entry.reportId);
      if (!unavailable) {
        try { ({ report, bytes } = await bridge.read(pair, previous ? { previous } : {})); }
        catch (error) { if (error.code !== 'artifact-withdrawn') throw error; unavailable = true; }
      }
      current();
      const review = Object.freeze({
        kind: 'review', operationId: receipt.operationId, position: receipt.position,
        report: report ? structuredClone(report) : null, unavailable,
      });
      previews.set(review, { pair, report, bytes, unavailable, previous });
      return review;
    }),

    decide: (review, decision) => exclusive(async () => {
      const selected = previews.get(review);
      if (!selected || !['accepted', 'refused', 'withdrawn'].includes(decision) ||
          (selected.unavailable ? decision !== 'withdrawn' : decision === 'withdrawn')) throw refuse('invalid-decision');
      const staged = unwrap(await store.settle({ ...selected.pair, decision, bytes: decision === 'accepted' ? selected.bytes : null }));
      previews.delete(review);
      if (!staged.pending) throw refuse('local-write-unconfirmed');
      return confirmPending({ ...staged.pending, previous: selected.previous });
    }),

    recover: () => exclusive(async () => {
      const local = unwrap(await store.read());
      return local.pending ? confirmPending(local.pending) : local;
    }),
  });
}
