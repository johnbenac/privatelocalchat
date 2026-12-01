// The shell may select a saved report for one send in the current chat.
// Feed credentials and the pending send choice remain in this tab.
export function createPrivateReportController({ registry, encounters, currentThread, newId }) {
  const secrets = new Map();
  let choice = null;

  function participants() {
    const thread = currentThread();
    if (!thread || thread.temporary || thread.mind) return { thread: null, participants: [] };
    return { thread: thread.id, participants: encounters.participants({ thread: thread.id }) };
  }

  async function read() {
    const current = await registry.read();
    if (current.ok || typeof registry.readRetired !== 'function') return current;
    const retired = await registry.readRetired();
    return retired.ok ? { ok: true, retired: true, feeds: [] } : current;
  }

  async function approve(draft, { token, replaceRetired = false } = {}) {
    const roster = participants();
    const recipient = roster.participants.find(person => person.id === draft.recipient);
    if (!roster.thread || roster.thread !== draft.thread || recipient?.kind !== 'agent' || !recipient.individualId
        || !roster.participants.some(person => person.id === draft.speaker)) {
      return { ok: false, message: 'Choose the people in this conversation before approving the feed.' };
    }
    if (token !== undefined && (typeof token !== 'string' || token.length > 4096 || /[\r\n]/.test(token))) {
      return { ok: false, message: 'The feed access token is invalid.' };
    }
    const id = newId();
    const secretRef = token ? 'secret:report-' + id : undefined;
    const feed = {
      id, label: draft.label, baseUrl: draft.baseUrl, ...(secretRef ? { secretRef } : {}),
      approval: { thread: roster.thread, speaker: draft.speaker, audience: [draft.recipient], kind: 'report',
        sourceId: draft.sourceId, sourceAudience: draft.sourceAudience, policyId: 'plc:report-' + id, policyRevision: 1 }
    };
    if (replaceRetired && typeof registry.reapprove !== 'function') return { ok: false, code: 'feed-not-approved' };
    const result = await (replaceRetired ? registry.reapprove(feed) : registry.approve(feed));
    if (result.ok && replaceRetired) { secrets.clear(); choice = null; }
    if (result.ok && secretRef) secrets.set(secretRef, token);
    return result;
  }

  async function revoke(id) {
    const saved = await registry.withFeed(id, feed => feed.secretRef);
    const result = await registry.revoke(id);
    if (result.ok && saved.ok) secrets.delete(saved.value);
    if (result.ok && choice?.feedId === id) choice = null;
    return result;
  }

  async function choose(id, receiver) {
    const roster = participants();
    const saved = await registry.withFeed(id, feed =>
      feed.approval.thread === roster.thread && feed.approval.audience.includes(receiver));
    if (!saved.ok || !saved.value || currentThread()?.id !== roster.thread) {
      return { ok: false, message: 'This feed is not available for that recipient.' };
    }
    choice = { thread: roster.thread, feedId: id, receiver };
    return { ok: true };
  }

  function chooseRecipient(receiver) {
    const roster = participants();
    const person = roster.participants.find(entry => entry.id === receiver);
    if (person?.kind !== 'agent' || !person.individualId) {
      return { ok: false, message: 'Choose a receiving individual in this conversation.' };
    }
    choice = { thread: roster.thread, feedId: null, receiver };
    return { ok: true };
  }

  function take(thread) {
    if (!choice || choice.thread !== thread.id) return null;
    const { feedId, receiver } = choice;
    choice = null;
    return { feedId, receiver, localOnly: true };
  }

  return {
    read, participants, approve, revoke, choose, chooseRecipient, take,
    resolveSecret: reference => secrets.get(reference)
  };
}
