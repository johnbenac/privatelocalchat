// The shell may select a saved report for one send in the current chat.
// The credential remains in memory. Routing survives a reload through the supplied sessionStorage interface.
const CHOICE_KEY = 'plc.privateReplyChoice.v1';

export function createPrivateReportController({ registry, encounters, currentThread, newId, session }) {
  const secrets = new Map();
  const invalid = { localOnly: true, invalid: true };

  function readChoices() {
    const raw = session.getItem(CHOICE_KEY);
    if (raw === null) return [];
    const choices = JSON.parse(raw);
    if (!Array.isArray(choices) || choices.some(item => !item || typeof item.thread !== 'string'
        || typeof item.receiver !== 'string' || typeof item.ticket !== 'string'
        || (item.draft !== undefined && typeof item.draft !== 'string')
        || (item.feedId !== null && typeof item.feedId !== 'string'))
        || new Set(choices.map(item => item.thread)).size !== choices.length) throw new Error('Invalid choice.');
    return choices;
  }

  function writeChoices(choices) {
    const text = JSON.stringify(choices);
    session.setItem(CHOICE_KEY, text);
    return session.getItem(CHOICE_KEY) === text;
  }

  function remember(thread, receiver, feedId) {
    try {
      const choices = readChoices().filter(item => item.thread !== thread);
      const ticket = newId();
      return writeChoices([...choices, { thread, receiver, feedId, ticket }]) ? { ok: true } : { ok: false };
    } catch { return { ok: false }; }
  }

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
    if (result.ok && replaceRetired) secrets.clear();
    if (result.ok && secretRef) secrets.set(secretRef, token);
    return result;
  }

  async function revoke(id) {
    const saved = await registry.withFeed(id, feed => feed.secretRef);
    const result = await registry.revoke(id);
    if (result.ok && saved.ok) secrets.delete(saved.value);
    return result;
  }

  async function choose(id, receiver) {
    const roster = participants();
    const saved = await registry.withFeed(id, feed =>
      feed.approval.thread === roster.thread && feed.approval.audience.includes(receiver));
    if (!saved.ok || !saved.value || currentThread()?.id !== roster.thread) {
      return { ok: false, message: 'This feed is not available for that recipient.' };
    }
    return remember(roster.thread, receiver, id);
  }

  function chooseRecipient(receiver) {
    const roster = participants();
    const person = roster.participants.find(entry => entry.id === receiver);
    if (person?.kind !== 'agent' || !person.individualId) {
      return { ok: false, message: 'Choose a receiving individual in this conversation.' };
    }
    return remember(roster.thread, receiver, null);
  }

  function clearSelection(threadId = currentThread()?.id, ticket = null) {
    if (!threadId) return { ok: false };
    try {
      const choices = readChoices();
      const next = choices.filter(item => item.thread !== threadId || (ticket !== null && item.ticket !== ticket));
      return { ok: choices.length === next.length || writeChoices(next) };
    } catch { return { ok: false }; }
  }

  function draftFor(threadId) {
    try {
      const choice = readChoices().find(item => item.thread === threadId);
      return choice ? choice.draft ?? '' : null;
    } catch { return ''; }
  }

  function saveDraft(threadId, text) {
    try {
      const choices = readChoices();
      const entry = choices.find(item => item.thread === threadId);
      if (!entry) return false;
      if ((entry.draft ?? '') !== text) {
        writeChoices(choices.map(item => item === entry ? { ...entry, draft: text } : item));
      }
      return true;
    } catch { return true; }
  }

  function selected(thread) {
    try {
      const choice = readChoices().find(item => item.thread === thread.id);
      if (!choice) return null;
      const { feedId, receiver, ticket } = choice;
      return { feedId, receiver, localOnly: true, consume: () => { if (!draftFor(thread.id)) clearSelection(thread.id, ticket); } };
    } catch { return invalid; }
  }

  return {
    read, participants, approve, revoke, choose, chooseRecipient, clearSelection, selected, draftFor, saveDraft,
    resolveSecret: reference => secrets.get(reference)
  };
}
