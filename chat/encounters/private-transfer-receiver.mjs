// No automatic decision. Preview reads one exact undecided item from what the
// operator bridge verified; the person accepts, refuses or acknowledges a
// withdrawal. One local write stores the operation and the report together.
import { readSelectedReport } from './selected-report-wire.mjs';

const refuse = code => Object.assign(new Error('Private transfer: ' + code), { code });
const unwrap = result => {
  if (!result?.ok) throw refuse(result?.code || 'local-write-unconfirmed');
  return result.result;
};

export function createPrivateTransferReceiver({ bridge, store, recipient, guard = () => true }) {
  const previews = new WeakMap();
  let running = false;
  const current = () => { if (!guard()) throw refuse('receiver-approval-changed'); };
  async function exclusive(run) {
    if (running) throw refuse('receiver-busy');
    running = true;
    try { current(); return await run(); } finally { running = false; }
  }
  const decided = (local, operationId, id) => local.operations.some(op => op.operationId === operationId && op.reportId === id);

  return Object.freeze({
    preview: () => exclusive(async () => {
      const local = unwrap(await store.read());
      const { operations } = await bridge.inbox();
      for (const operation of operations) {
        for (const item of operation.items) {
          if (!item.usable || decided(local, operation.operationId, item.id)) continue;
          const unavailable = item.change === 'tombstone';
          let report = null, bytes = null;
          if (!unavailable) {
            bytes = await bridge.read({ operationId: operation.operationId, id: item.id });
            const read = await readSelectedReport(bytes.slice(), { recipient, previous: local.frontiers.find(f => f.id === item.id) });
            if (!read.ok) throw refuse(read.code);
            report = read.report;
          }
          current();
          const review = Object.freeze({ kind: 'review', operationId: operation.operationId, sender: operation.sender,
            report: report ? structuredClone(report) : null, unavailable });
          previews.set(review, { operationId: operation.operationId, item, bytes, unavailable });
          return review;
        }
      }
      return { kind: 'empty' };
    }),

    decide: (review, decision) => exclusive(async () => {
      const selected = previews.get(review);
      if (!selected || !['accepted', 'refused', 'withdrawn'].includes(decision) ||
          (selected.unavailable ? decision !== 'withdrawn' : decision === 'withdrawn')) throw refuse('invalid-decision');
      const state = unwrap(await store.settle({ operationId: selected.operationId, item: {
        id: selected.item.id, revision: selected.item.revision, previous: selected.item.previous,
        change: selected.item.change, object: selected.unavailable ? null : { sha256: selected.item.sha256, byteCount: selected.item.byteCount },
      }, decision, bytes: decision === 'accepted' ? selected.bytes : null }));
      previews.delete(review);
      current();
      const { operations } = await bridge.inbox();
      const op = operations.find(entry => entry.operationId === selected.operationId);
      if (op && op.items.every(item => !item.usable || decided(state, selected.operationId, item.id))) {
        await bridge.discard({ operationId: selected.operationId }).catch(() => {});
      }
      return { ...state, decision };
    }),

    recover: () => exclusive(async () => ({ ...unwrap(await store.read()), pending: null })),
  });
}
