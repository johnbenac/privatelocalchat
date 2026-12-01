import { createObservationAdmission } from './observation-admission.mjs';

const failure = (message) => new Error(message);

export function createReceiverFeed({ registry, openFeed, encounters }) {
  const sessions = new Map();
  const retentionBreaks = new Map();

  async function prepare({ feedId, receiver, thread, signal }) {
    if (thread.temporary) throw failure('Private feeds are unavailable in a temporary chat.');
    const selected = await registry.withFeed(feedId, (feed, { revision }) => {
      if (feed.approval.thread !== thread.id || !feed.approval.audience.includes(receiver)) return null;
      return { feed, revision };
    });
    if (!selected.ok || !selected.value) {
      throw failure('The selected feed is unavailable for this recipient.');
    }

    const { feed, revision } = selected.value;
    const selectedPolicy = JSON.stringify([feed.baseUrl, feed.approval.sourceId,
      feed.approval.policyId, feed.approval.policyRevision]);
    if (retentionBreaks.get(feedId) === selectedPolicy) {
      throw failure('The feed missed updates. Review the source selection before using it again.');
    }
    const previous = sessions.get(feedId);
    const session = previous?.revision === revision ? previous : {
      revision,
      transport: openFeed({ feed, revision }),
      busy: false,
      pending: null
    };
    sessions.set(feedId, session);
    if (session.busy) throw failure('This feed is already being read.');
    session.busy = true;
    try {
      signal?.throwIfAborted();
      const result = session.pending ?? await session.transport.poll(signal);
      if (result.status?.phase === 'resyncing' || result.observations?.some(item => item.afterGap)) {
        retentionBreaks.set(feedId, selectedPolicy);
        throw failure('The feed missed updates. Review the source selection before using it again.');
      }
      if (!result.ok) throw failure('The selected feed could not be read.');
      // A receipt may fail after transport advances the cursor. Replay these
      // observations through the idempotent writer before requesting more.
      session.pending = result;
      signal?.throwIfAborted();
      // The transport's authorization check ends at observation delivery. The
      // registry lock orders the subsequent local receipts against revocation.
      const admitted = await registry.withFeed(feedId, async (current, { guard }) => {
        const admission = createObservationAdmission({ encounters, approval: current.approval });
        for (const observation of result.observations) {
          signal?.throwIfAborted();
          if (!guard()) throw failure('The selected feed changed.');
          const receipt = await admission.admit(observation);
          if (!receipt.ok) throw failure('The selected feed report could not be admitted.');
        }
        return true;
      }, { expectedRevision: revision });
      if (!admitted.ok || admitted.value !== true) throw failure('The selected feed changed.');
      session.pending = null;
      return {
        revision,
        async confirm() {
          const current = await registry.withFeed(feedId, () => true, { expectedRevision: revision });
          return current.ok && current.value === true;
        },
        async withCurrent(run) {
          return registry.withFeed(feedId, (_entry, { guard }) => run(guard), { expectedRevision: revision });
        }
      };
    } finally {
      session.busy = false;
    }
  }

  return { prepare };
}
