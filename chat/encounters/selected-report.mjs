// The wire encoder is an exact copy of T1842 contracts/selected-report/1/reference.mjs
// from Platform 3b1f36ad9940de3f746ae530c7c49815b21542e2. This producer owns disclosure.
import { assistantId, audienceWithin, orderEvents, personId, tupleDigest } from './records.mjs';
import { encodeSelectedReport, FORMAT } from './selected-report-wire.mjs';

const refuse = code => ({ ok: false, code });
const boundedIds = ids => Array.isArray(ids) && ids.every(id => typeof id === 'string') &&
  new Set(ids).size === ids.length;
const reportParticipant = ({ id, kind, standing, individualId }) =>
  ({ id, kind, standing, individualId: individualId ?? null });

function permits(event, encounter, recipients, people) {
  if (event.audience?.scope === 'list' && Array.isArray(event.audience.participants)) {
    return audienceWithin({ scope: 'list', participants: recipients }, event.audience);
  }
  if (event.audience?.scope !== 'encounter') return false;
  // The two built-in participants exist from creation. A later registration alone
  // cannot establish that an encounter-wide occurrence originally included it.
  const defaults = new Set([personId(encounter.thread), assistantId(encounter.thread)]);
  return recipients.every(id => id === event.speaker ||
    (defaults.has(id) && people[id]?.origin?.kind === 'local'));
}

function selectEvents(ledger, encounter, recipients, requested, count) {
  const candidates = new Map();
  for (const { id } of orderEvents(ledger, encounter.id)) {
    const event = ledger.events[id];
    if (requested ? !requested.has(id) : event.standing === 'legacy') { count('not-selected'); continue; }
    if (event.private === true || event.audience?.scope === 'private') { count('private'); continue; }
    if (!permits(event, encounter, recipients, ledger.participants)) { count('outside-audience'); continue; }
    if (event.state !== 'final') { count('unavailable-content'); continue; }
    candidates.set(id, event);
  }
  return candidates;
}

function orderedLineage(candidates, count) {
  const included = new Map();
  const pending = new Map(candidates);
  while (pending.size) {
    let advanced = false;
    for (const [id, event] of pending) {
      const links = [event.corrects, event.supersedes,
        ...(event.derivedFrom ?? []), ...(event.causes ?? [])].filter(ref => ref != null);
      if (links.some(ref => {
        const source = candidates.get(ref);
        return !source || (source.clock.domain === event.clock.domain &&
          source.clock.position >= event.clock.position);
      })) {
        pending.delete(id);
        continue;
      }
      if (!links.every(ref => included.has(ref))) continue;
      included.set(id, event);
      pending.delete(id);
      advanced = true;
    }
    if (!advanced) break;
  }
  const omitted = candidates.size - included.size;
  if (omitted) count('unavailable-lineage', omitted);
  return [...included.values()];
}

function reportEvent(event, audience, count) {
  const { id, occ, speaker, standing, expression, modality, outcome, clock } = event;
  const content = modality !== 'supplied-audio' && typeof event.content?.text === 'string'
    ? { text: event.content.text, digest: event.content.digest } : null;
  if (!content) count(modality === 'supplied-audio' ? 'unsupported-modality' : 'unavailable-content');
  return {
    id, occ: { source: occ?.source, id: occ?.id, digest: occ?.digest }, speaker,
    audience, sourceAudience: event.audience.scope, standing, expression, modality, outcome, content,
    clock: { domain: clock.domain, position: clock.position },
    corrects: event.corrects ?? null, supersedes: event.supersedes ?? null,
    derivedFrom: [...(event.derivedFrom ?? [])], causes: [...(event.causes ?? [])],
  };
}

/** Read one saved encounter from a trusted ledger snapshot. Selection never mutates the ledger. */
export async function exportSelectedReport(ledger, { encounterId, recipientIds, eventIds, system } = {}) {
  if (system !== undefined && typeof system !== 'string') return refuse('system');
  const encounter = Object.hasOwn(ledger?.encounters ?? {}, encounterId) ? ledger.encounters[encounterId] : null;
  if (!encounter || encounter.id !== encounterId || typeof encounter.thread !== 'string') return refuse('unknown-encounter');
  if (ledger.intent) return refuse('encounter-pending');
  if (!boundedIds(recipientIds) || !recipientIds.length || recipientIds.length > 64) return refuse('audience');
  if (eventIds !== undefined && (!boundedIds(eventIds) || !eventIds.length || eventIds.some(id =>
    !Object.hasOwn(ledger.events, id) || ledger.events[id].encounter !== encounterId))) return refuse('event-selection');

  const audience = [...recipientIds];
  const people = ledger.participants;
  if (audience.some(id => !Object.hasOwn(people, id) || people[id].encounter !== encounterId)) return refuse('attribution');

  const counts = new Map();
  const count = (reason, amount = 1) => counts.set(reason, (counts.get(reason) ?? 0) + amount);
  const candidates = selectEvents(ledger, encounter, audience, eventIds && new Set(eventIds), count);
  if (candidates.size > 256) return refuse('event-limit');
  const selected = orderedLineage(candidates, count);
  if (!selected.length) return refuse('no-events');
  const speakers = new Set([...audience, ...selected.map(event => event.speaker)]);
  if ([...speakers].some(id => !Object.hasOwn(people, id) || people[id].encounter !== encounterId)) return refuse('attribution');
  const events = selected.map(event => reportEvent(event, audience, count));
  const participants = [...speakers].map(id => reportParticipant(people[id]));
  const omissions = [...counts].map(([reason, count]) => ({ reason, count }));
  // A report starts its own revision sequence. Bind its source revision to the
  // actual disclosed snapshot, without hashing undisclosed event data.
  const source = { system: system ?? 'plc:local', encounter: encounterId,
    revision: 'selection:' + tupleDigest(encounterId, audience, participants, events, omissions) };
  const id = 'report:' + tupleDigest(source.system, source.encounter, source.revision);
  try {
    const bytes = await encodeSelectedReport({
      format: FORMAT, id, revision: 1, previous: null, source, audience, participants, events, omissions,
    }, { recipient: audience[0] });
    return { ok: true, bytes, omissions };
  } catch (error) {
    return refuse(error.code ?? 'export-failed');
  }
}
