// What a receiving individual may be told: the person's saved sharing policy (docs/RECEIVER-POLICY.md). Pure data functions plus one small store; no DOM.
//
// A receiving individual is a participant of a conversation other than the person and the default assistant. The composer (chat/context/composer.mjs) applies this policy at the
// provider boundary. The default is the safe one: nothing personal, no line without a recorded audience, every recorded line the audience already permits.
//
//   stored under the key plc.receiverPolicy.v1 (format 1):
//     { v: 1, legacyTranscript: 'exclude'|'include', personal: { memory, preferences, systemPrompt },
//       standings: null | [standing...], handleMap: { handle: participantId }, revision?: number }
//
//   handleMap: a package report names a participant ONLY through this map. A handle is kept exactly as supplied (never trimmed or rewritten, never called verified); a blank
//   handle names nobody and is refused.
export const KEY = 'plc.receiverPolicy.v1';
export const FORMAT = 1;
export const LOCK = 'plc-receiver-policy';
export const MAX_HANDLES = 64, MAX_HANDLE = 120, MAX_ID = 300;

/** the kinds of recorded line a person can switch off, in plain words (the ledger's standings; 'legacy' is the separate legacyTranscript choice) */
export const STANDING_CHOICES = Object.freeze([
  ['recorded', 'Lines as they were said'],
  ['reported', 'Reports brought in from outside'],
  ['authored-seed', 'Authored notes from packages'],
  ['synthetic-report', 'Fictional reports from packages'],
  ['correction', 'Corrections'],
  ['continued', 'Continued replies'],
  ['revised', 'Revised lines'],
  ['regenerated', 'Regenerated replies'],
  ['retried', 'Retried replies'],
  ['derived', 'Lines worked out from other lines'],
]);
const STANDING_IDS = new Set(STANDING_CHOICES.map(([id]) => id));
export const PERSONAL = Object.freeze([
  ['memory', 'Your memory', 'The things you asked the app to remember. Never used in a temporary chat.'],
  ['preferences', 'Your preferences', 'Your standing instructions for how replies should be written.'],
  ['systemPrompt', 'This chat’s instructions', 'The instructions you set for this chat.'],
]);

const nullMap = (entries = []) => { const m = Object.create(null); for (const [k, v] of entries) Object.defineProperty(m, k, { value: v, enumerable: true, writable: true, configurable: true }); return m; };
export const defaultPolicy = () => ({ v: FORMAT, legacyTranscript: 'exclude', personal: { memory: false, preferences: false, systemPrompt: false }, standings: null, handleMap: nullMap() });

const fail = (code, message) => Object.assign(new Error(message), { name: 'ReceiverPolicyError', code });

/** The handle map entries that can be kept: a non-blank handle (kept exactly), a participant id of a sensible size. Anything else is dropped (and counted). */
function cleanHandles(raw) {
  const out = nullMap(); let dropped = 0;
  const entries = raw && typeof raw === 'object' && !Array.isArray(raw) ? Object.entries(raw) : [];
  for (const [handle, id] of entries) {
    if (typeof id !== 'string' || !id || id.length > MAX_ID || typeof handle !== 'string' || !handle.trim() || handle.length > MAX_HANDLE || Object.keys(out).length >= MAX_HANDLES) { dropped++; continue; }
    Object.defineProperty(out, handle, { value: id, enumerable: true, writable: true, configurable: true });
  }
  return { map: out, dropped };
}

/** Read a stored value: { ok, policy, damaged? } or { ok:false, blocked:true } when a newer version wrote it (this version never rewrites that). Unknown or damaged fields fall back to the safe default. */
export function parsePolicy(raw) {
  if (raw == null || raw === '') return { ok: true, policy: defaultPolicy(), stored: false };
  let value; try { value = JSON.parse(raw); } catch { return { ok: true, policy: defaultPolicy(), stored: true, damaged: true }; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: true, policy: defaultPolicy(), stored: true, damaged: true };
  if (Number.isInteger(value.v) && value.v > FORMAT) return { ok: false, blocked: true, code: 'newer', message: 'Your sharing choices were saved by a newer version of the app, so this version leaves them as they are.' };
  const base = defaultPolicy();
  const personal = value.personal && typeof value.personal === 'object' ? value.personal : {};
  const standings = Array.isArray(value.standings) ? [...new Set(value.standings.filter((s) => STANDING_IDS.has(s)))] : null;
  const { map, dropped } = cleanHandles(value.handleMap);
  const policy = {
    v: FORMAT,
    legacyTranscript: value.legacyTranscript === 'include' ? 'include' : 'exclude',
    personal: { memory: personal.memory === true, preferences: personal.preferences === true, systemPrompt: personal.systemPrompt === true },
    standings: value.standings === undefined || value.standings === null ? base.standings : standings,
    handleMap: map,
  };
  const revision = Number.isSafeInteger(value.revision) && value.revision > 0 ? value.revision : 0;
  return { ok: true, policy, stored: true, revision, ...(dropped ? { damaged: true } : {}) };
}

export const serialize = (policy) => JSON.stringify({ v: FORMAT, legacyTranscript: policy.legacyTranscript, personal: { ...policy.personal }, standings: policy.standings === null ? null : [...policy.standings], handleMap: Object.fromEntries(Object.entries(policy.handleMap)) });

const clonePolicy = (p) => ({ v: FORMAT, legacyTranscript: p.legacyTranscript, personal: { ...p.personal }, standings: p.standings === null ? null : [...p.standings], handleMap: nullMap(Object.entries(p.handleMap)) });

/** One edit, as a new policy (the input is not changed). Throws a ReceiverPolicyError with a plain message for an edit that cannot be kept. */
export function applyEdit(policy, edit) {
  const next = clonePolicy(policy);
  switch (edit?.kind) {
    case 'reset': return defaultPolicy();
    case 'legacy':
      if (edit.value !== 'include' && edit.value !== 'exclude') throw fail('edit', 'Choose include or leave out.');
      next.legacyTranscript = edit.value; return next;
    case 'personal':
      if (!PERSONAL.some(([id]) => id === edit.name) || typeof edit.value !== 'boolean') throw fail('edit', 'That choice does not exist.');
      next.personal[edit.name] = edit.value; return next;
    case 'standings':
      if (edit.value === null) { next.standings = null; return next; }
      if (!Array.isArray(edit.value) || !edit.value.every((s) => STANDING_IDS.has(s))) throw fail('edit', 'That kind of line does not exist.');
      next.standings = [...new Set(edit.value)]; return next;
    case 'handle': {
      const { handle, participant } = edit;
      if (typeof handle !== 'string' || !handle.trim()) throw fail('handle-blank', 'A blank name does not name anyone. Type the name exactly as the report spells it.');
      if (handle.length > MAX_HANDLE) throw fail('handle-long', 'That name is too long.');
      if (typeof participant !== 'string' || !participant || participant.length > MAX_ID) throw fail('handle-participant', 'Choose who that name stands for.');
      if (!Object.hasOwn(next.handleMap, handle) && Object.keys(next.handleMap).length >= MAX_HANDLES) throw fail('handle-many', 'There are too many names. Remove one first.');
      Object.defineProperty(next.handleMap, handle, { value: participant, enumerable: true, writable: true, configurable: true }); return next;
    }
    case 'unhandle':
      if (typeof edit.handle !== 'string') throw fail('edit', 'That name is not in the list.');
      delete next.handleMap[edit.handle]; return next;
    default: throw fail('edit', 'That change is not understood.');
  }
}

/** the policy as the composer takes it (composer.mjs input.policy); a saved standings list restricts, none means every standing the audience already permits */
export function composerPolicy(policy) {
  return { personal: { ...policy.personal }, legacyTranscript: policy.legacyTranscript, ...(policy.standings === null ? {} : { standings: [...policy.standings] }), handleMap: Object.fromEntries(Object.entries(policy.handleMap)) };
}

/** The policy in plain words, one line each: what a receiving individual is told and what it is not. */
export function describePolicy(policy) {
  const lines = [];
  lines.push({ id: 'transcript', told: true, text: 'The lines of this conversation that were said to it or in front of it.' });
  lines.push({ id: 'legacy', told: policy.legacyTranscript === 'include', text: policy.legacyTranscript === 'include' ? 'Older lines with no record of who they were for.' : 'Older lines with no record of who they were for are left out.' });
  for (const [id, label] of PERSONAL) lines.push({ id, told: policy.personal[id] === true, text: label + (policy.personal[id] === true ? ': shared.' : ': not shared.') });
  if (policy.standings !== null) {
    const kept = STANDING_CHOICES.filter(([id]) => policy.standings.includes(id)).map(([, label]) => label.toLowerCase());
    lines.push({ id: 'standings', told: policy.standings.length > 0, text: policy.standings.length ? 'Only these kinds of line: ' + kept.join(', ') + '.' : 'No recorded lines are shared.' });
  }
  const n = Object.keys(policy.handleMap).length;
  lines.push({ id: 'handles', told: n > 0, text: n ? n + ' name' + (n === 1 ? '' : 's') + ' in reports stand for a person here. They are never marked as checked.' : 'No name in a report stands for anyone here.' });
  return lines;
}

/** the store: one saved policy, changed only by an edit made under a lock so two tabs never lose each other's change */
export function createReceiverPolicyStore({ storage, locks = globalThis.navigator?.locks } = {}) {
  const read = () => { let raw; try { raw = storage.getItem(KEY); } catch { return { ok: false, code: 'storage', message: 'Your sharing choices could not be read.' }; } return parsePolicy(raw); };
  async function update(edit) {
    if (!locks?.request) return { ok: false, code: 'unsupported', message: 'This browser cannot keep sharing choices safely when the app is open in more than one tab (it lacks Web Locks), so nothing was changed.' };
    return locks.request(LOCK, { mode: 'exclusive' }, async () => {
      const current = read();
      if (!current.ok) return current;
      let next; try { next = applyEdit(current.policy, edit); } catch (error) { return { ok: false, code: error.code || 'edit', message: error.message }; }
      const policyText = serialize(next);
      if (current.stored && !current.damaged && policyText === serialize(current.policy)) return { ok: true, policy: current.policy, changed: false };
      // An edit can restore the same visible choices and still revoke an older request.
      // Legacy format-1 policies have no revision and start at zero.
      const revision = (current.revision ?? 0) + 1;
      if (!Number.isSafeInteger(revision)) return { ok: false, code: 'revision-limit', message: 'Your sharing choices could not be revised.' };
      const text = JSON.stringify({ ...JSON.parse(policyText), revision });
      try { storage.setItem(KEY, text); } catch { return { ok: false, code: 'write-failed', message: 'Your sharing choice could not be saved. Nothing was changed.' }; }
      const back = read();
      if (!back.ok || back.revision !== revision || serialize(back.policy) !== policyText) return { ok: false, code: 'unconfirmed', message: 'Your sharing choice could not be confirmed as saved. Check it and try again.' };
      return { ok: true, policy: back.policy, changed: true };
    });
  }
  return { read, update, KEY };
}

const REASONS = Object.freeze({
  'personal-scope': 'you have not shared it',
  'temporary-chat': 'this is a temporary chat',
  'memory-off': 'your memory is switched off',
  'legacy-excluded': 'there is no record of who it was for',
  'audience': 'it was not meant for this individual',
  'standing': 'you left out that kind of line',
  'carrier-message-not-permitted': 'the message that carried it is not shared',
  'not-this-individual': 'it belongs to another individual',
  'notice': 'it is a notice from the app',
  'excluded-by-person': 'you took it out of the conversation',
});
const KIND_WORDS = Object.freeze({ message: ['line of the conversation', 'lines of the conversation'], document: ['document', 'documents'], memory: ['memory', 'memory'], preferences: ['preferences', 'preferences'],
  summary: ['summary', 'summary'], design: ['character design', 'character designs'], lore: ['piece of lore', 'pieces of lore'], report: ['report', 'reports'], event: ['recorded event', 'recorded events'] });
const noun = (kind, n) => (KIND_WORDS[kind] || [kind, kind + 's'])[n === 1 ? 0 : 1];
export const explainReason = (reason) => REASONS[reason] || 'it is not allowed for this individual';

/** What the composer decided, in plain words and counts only (never the text): { told: [{ kind, count, text }], left: [{ kind, reason, count, text }], error? } */
export function summarizeComposition(result, extraOmitted = []) {
  if (result?.error) return { told: [], left: [], error: result.error.message };
  const told = new Map(), left = new Map();
  for (const item of result?.items || []) told.set(item.kind, (told.get(item.kind) || 0) + 1);
  for (const e of [...(result?.excluded || []), ...extraOmitted.map((o) => ({ kind: 'document', reason: o.why === 'too-long' ? 'too-long' : o.why === 'not-text' ? 'not-text' : 'unavailable' }))]) {
    const key = e.kind + '\u0000' + e.reason; left.set(key, { kind: e.kind, reason: e.reason, count: (left.get(key)?.count || 0) + 1 });
  }
  const leftReason = (r) => (r === 'too-long' ? 'it is too long to hand over whole' : r === 'not-text' ? 'it is a picture' : r === 'unavailable' ? 'it could not be read' : explainReason(r));
  return {
    told: [...told].map(([kind, count]) => ({ kind, count, text: count + ' ' + noun(kind, count) })),
    left: [...left.values()].map(({ kind, reason, count }) => ({ kind, reason, count, text: count + ' ' + noun(kind, count) + ' left out: ' + leftReason(reason) + '.' })),
  };
}
