// A portable encounter contains historical records, never a writer or a grant.
import {
  EXPRESSIONS, MODALITIES, PARTICIPANT_KINDS, assistantId, audienceWithin, digestOf,
  encounterId, isId, isObj, isRef, personId, tupleDigest,
} from './records.mjs';

const kinds = ['encounters', 'participants', 'events'];
const standings = ['recorded', 'reported', 'correction', 'continued', 'revised', 'regenerated', 'retried', 'derived', 'legacy'];
const outcomes = ['complete', 'stopped', 'failed', 'length', 'interrupted', 'received'];
const counter = value => Number.isSafeInteger(value) && value >= 0;
const timestamp = value => Number.isFinite(value) && value >= 0;
const hash = value => typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value);
const safeId = value => isId(value) && !['__proto__', 'constructor', 'prototype'].includes(value);
const safeRef = value => isRef(value) && !['__proto__', 'constructor', 'prototype'].includes(value);
const own = (map, key) => Object.hasOwn(map, key) ? map[key] : undefined;
const portableMaps = () => ({ encounters: Object.create(null), participants: Object.create(null), events: Object.create(null) });
function check(ok, message) {
  if (!ok) throw new Error('Portable conversation records: ' + message);
}

function references(ids) {
  check(Array.isArray(ids) && ids.every(safeId) && ids.length === new Set(ids).size, 'invalid reference list.');
  return [...ids];
}

function projectPerson(p, id) {
  check(p.id === id && safeId(id) && PARTICIPANT_KINDS.includes(p.kind) &&
    typeof p.name === 'string' && p.name.length <= 120 &&
    (p.individualId == null || safeId(p.individualId)), 'invalid participant.');
  check(['local-device', 'runtime-projection', 'asserted'].includes(p.standing), 'invalid participant standing.');
  const origin = { kind: p.origin?.kind === 'local' ? 'local' : 'explicit-input' };
  if (typeof p.origin?.note === 'string' && p.origin.note.length <= 200) origin.note = p.origin.note;
  return { id, encounter: p.encounter, kind: p.kind, name: p.name,
    standing: p.standing, individualId: p.individualId ?? null, origin };
}

function projectEvent(e, id) {
  check(e.id === id && safeId(id) && safeId(e.speaker) && safeId(e.occ?.source) && safeId(e.occ?.id) &&
    safeId(e.clock?.domain) && counter(e.clock?.position) && timestamp(e.clock?.receivedMs), 'invalid event identity or clock.');
  check(EXPRESSIONS.includes(e.expression) && MODALITIES.includes(e.modality) && standings.includes(e.standing), 'invalid event classification.');
  check((e.message === null || safeRef(e.message)) && (e.version === null || counter(e.version)) &&
    typeof e.inTranscript === 'boolean' && typeof e.observed === 'boolean', 'invalid transcript reference.');
  const open = e.state === 'open';
  check(open ? e.content === null && e.occ.digest === null && e.outcome === null :
    e.state === 'final' && outcomes.includes(e.outcome) && hash(e.occ.digest) && isObj(e.content),
  'invalid event state.');
  const content = open ? null : { text: e.content.text, digest: e.content.digest };
  check(open || (content.text === null && content.digest === null) ||
    (typeof content.text === 'string' && digestOf(content.text) === content.digest), 'event content does not match its digest.');
  const audience = { scope: e.audience?.scope };
  if (audience.scope === 'list') {
    audience.participants = references(e.audience.participants);
    check(audience.participants.length > 0 && audience.participants.length <= 64, 'invalid audience size.');
  } else check(audience.scope === 'encounter', 'unsupported event audience.');
  const event = {
    id, encounter: e.encounter, thread: e.thread, message: e.message, version: e.version,
    occ: { source: e.occ.source, id: e.occ.id, digest: e.occ.digest },
    speaker: e.speaker, audience, expression: e.expression, modality: e.modality, standing: e.standing,
    state: e.state, outcome: e.outcome, content, inTranscript: e.inTranscript, authority: 'none',
    observed: e.observed, clock: { domain: e.clock.domain, position: e.clock.position, receivedMs: e.clock.receivedMs },
  };
  if (e.private === true) event.private = true;
  for (const key of ['note', 'sourceOutcome']) {
    if (typeof e[key] === 'string') event[key] = e[key].slice(0, key === 'note' ? 200 : 80);
  }
  for (const key of ['corrects', 'supersedes']) {
    if (e[key] != null) {
      check(safeId(e[key]), 'invalid event ref.');
      event[key] = e[key];
    }
  }
  for (const key of ['derivedFrom', 'causes']) {
    if (e[key] != null) event[key] = references(e[key]);
  }
  if (e.copiedFrom != null) {
    const { event: sourceEvent, source, occurrence } = e.copiedFrom;
    check([sourceEvent, source, occurrence].every(safeId), 'invalid copy provenance.');
    event.copiedFrom = { event: sourceEvent, source, occurrence };
  }
  return event;
}

function projectEncounter(e, id) {
  check(e.id === id && safeId(id) && counter(e.seq) && timestamp(e.createdAt) && isObj(e.msgs) &&
    (e.thread === null ? id.startsWith('enc:ext:') : safeRef(e.thread) && id === encounterId(e.thread)), 'invalid encounter identity.');
  const msgs = Object.create(null);
  for (const [message, event] of Object.entries(e.msgs)) {
    check(safeRef(message) && safeId(event), 'invalid message index.');
    msgs[message] = event;
  }
  const projected = { id, thread: e.thread, seq: e.seq, createdAt: e.createdAt, msgs, origin: 'imported' };
  if (e.branchOf != null) {
    check(safeId(e.branchOf.encounter) && timestamp(e.branchOf.at), 'invalid branch origin.');
    projected.branchOf = { encounter: e.branchOf.encounter, at: e.branchOf.at };
  }
  for (const key of ['lineage', 'omittedLineage']) {
    if (e[key] == null) continue;
    check(isObj(e[key]), 'invalid branch lineage.');
    projected[key] = Object.create(null);
    for (const [message, link] of Object.entries(e[key])) {
      check(safeRef(message) && safeId(link?.encounter) && safeRef(link?.message) && safeId(link?.event), 'invalid branch reference.');
      projected[key][message] = { encounter: link.encounter, message: link.message, event: link.event };
    }
  }
  return projected;
}

function checkClosure(records, threads) {
  const occurrences = new Set();
  for (const e of Object.values(records.encounters)) {
    const messages = threads.get(e.thread);
    if (e.thread !== null) {
      check(messages, 'encounter belongs to a missing conversation.');
      for (const id of [personId(e.thread), assistantId(e.thread)]) {
        const person = own(records.participants, id);
        check(person?.encounter === e.id && person.origin.kind === 'local', 'encounter is missing a local participant.');
      }
    }
    for (const [message, id] of Object.entries(e.msgs)) {
      const event = own(records.events, id);
      check(messages?.has(message) && event?.encounter === e.id && event.message === message &&
        event.inTranscript, 'message index has a missing or different event.');
    }
  }
  for (const e of Object.values(records.events)) {
    const encounter = own(records.encounters, e.encounter);
    check(encounter && e.thread === encounter.thread &&
      own(records.participants, e.speaker)?.encounter === e.encounter, 'event belongs to a missing encounter or speaker.');
    check(e.message === null ? !e.inTranscript :
      !e.inTranscript || threads.get(e.thread)?.has(e.message), 'event refers to a missing transcript message.');
    const occurrence = JSON.stringify([e.occ.source, e.occ.id]);
    check(!occurrences.has(occurrence), 'duplicate source occurrence.');
    occurrences.add(occurrence);
    for (const id of e.audience.participants ?? []) {
      check(own(records.participants, id)?.encounter === e.encounter, 'audience participant belongs to a different encounter.');
    }
    for (const id of [e.corrects, ...(e.derivedFrom ?? [])].filter(Boolean)) {
      const source = own(records.events, id);
      check(source?.encounter === e.encounter && id !== e.id && audienceWithin(e.audience, source.audience),
        'event lineage has a missing or differently scoped source.');
    }
    for (const id of [e.supersedes, ...(e.causes ?? [])].filter(Boolean)) {
      check(own(records.events, id)?.encounter === e.encounter && id !== e.id, 'event lineage has a missing source.');
    }
  }
}

// projectThread follows active branch links by event ID alone. Keep a link to
// an omitted source as historical metadata so it cannot bind to unrelated
// data that happens to have the same ID at the destination.
function closeBranchLinks(records) {
  for (const e of Object.values(records.encounters)) {
    if (!e.lineage) continue;
    for (const [message, link] of Object.entries(e.lineage)) {
      const source = own(records.events, link.event);
      if (!source) {
        (e.omittedLineage ??= Object.create(null))[message] = link;
        delete e.lineage[message];
      } else {
        check(source.encounter === link.encounter && source.message === link.message, 'branch source does not match its reference.');
      }
    }
    if (!Object.keys(e.lineage).length) delete e.lineage;
  }
}

export function projectPortableEncounters(ledger, threads, { includeStandalone = false, standaloneIds = null } = {}) {
  check(isObj(ledger) && !ledger.intent && kinds.every(kind => isObj(ledger[kind])), 'conversation records are unavailable or changing.');
  const threadMessages = new Map(threads.filter(t => !t.temporary).map(t => [
    t.id, new Set(t.messages.map(m => m.id)),
  ]));
  const records = portableMaps();
  for (const [id, e] of Object.entries(ledger.encounters)) {
    if (threadMessages.has(e.thread) || (includeStandalone && e.thread === null && (!standaloneIds || standaloneIds.has(id)))) records.encounters[id] = projectEncounter(e, id);
  }
  for (const [id, p] of Object.entries(ledger.participants)) {
    if (Object.hasOwn(records.encounters, p.encounter)) records.participants[id] = projectPerson(p, id);
  }
  for (const [id, e] of Object.entries(ledger.events)) {
    if (Object.hasOwn(records.encounters, e.encounter)) records.events[id] = projectEvent(e, id);
  }
  closeBranchLinks(records);
  checkClosure(records, threadMessages);
  return records;
}

function canonical(value) {
  return JSON.stringify(value, (_, item) => isObj(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item);
}

export function validatePortableEncounters(records, threads) {
  const projected = projectPortableEncounters(records, threads, { includeStandalone: true });
  check(canonical(records) === canonical(projected), 'unexpected field, authority, or record outside the selected conversations.');
  return projected;
}

// Copying an encounter allocates new IDs without claiming a second delivery of
// its original occurrence. The old occurrence and ID remain historical labels.
export function copyPortableEncounters(records, threadMap) {
  const out = portableMaps();
  const encMap = new Map(), people = new Map(), events = new Map();
  for (const e of Object.values(records.encounters)) {
    const thread = threadMap.get(e.thread);
    if (thread) encMap.set(e.id, { id: encounterId(thread), thread });
  }
  for (const p of Object.values(records.participants)) {
    const target = encMap.get(p.encounter);
    if (!target) continue;
    const source = records.encounters[p.encounter].thread;
    const id = p.id === personId(source) ? personId(target.thread) :
      p.id === assistantId(source) ? assistantId(target.thread) : 'p:copy:' + tupleDigest(target.id, p.id);
    people.set(p.id, id);
    out.participants[id] = { ...p, id, encounter: target.id };
  }
  for (const e of Object.values(records.events)) {
    const target = encMap.get(e.encounter);
    if (target) events.set(e.id, 'ev:copy:' + tupleDigest(target.id, e.id));
  }
  for (const e of Object.values(records.events)) {
    const target = encMap.get(e.encounter);
    if (!target) continue;
    const id = events.get(e.id);
    const copy = { ...e, id, encounter: target.id, thread: target.thread, speaker: people.get(e.speaker),
      occ: { source: 'plc:portable-copy', id: 'copy:' + tupleDigest(target.id, e.occ.source, e.occ.id), digest: e.occ.digest },
      copiedFrom: e.copiedFrom ?? { event: e.id, source: e.occ.source, occurrence: e.occ.id },
      audience: e.audience.scope === 'list' ? { scope: 'list', participants: e.audience.participants.map(p => people.get(p)) } : e.audience,
      clock: e.clock.domain === 'encounter:' + e.encounter ? { ...e.clock, domain: 'encounter:' + target.id } : e.clock,
    };
    for (const key of ['corrects', 'supersedes']) if (copy[key]) copy[key] = events.get(copy[key]);
    for (const key of ['derivedFrom', 'causes']) if (copy[key]) copy[key] = copy[key].map(id => events.get(id));
    out.events[id] = copy;
  }
  for (const e of Object.values(records.encounters)) {
    const target = encMap.get(e.id);
    if (!target) continue;
    const copy = { ...e, ...target,
      msgs: Object.fromEntries(Object.entries(e.msgs).map(([msg, id]) => [msg, events.get(id)])),
      branchOf: e.branchOf ?? { encounter: e.id, at: e.createdAt },
    };
    if (e.lineage) {
      delete copy.lineage;
      copy.omittedLineage = { ...e.omittedLineage };
      for (const [message, link] of Object.entries(e.lineage)) {
        const source = encMap.get(link.encounter);
        if (source) {
          (copy.lineage ??= Object.create(null))[message] = {
            encounter: source.id, message: link.message, event: events.get(link.event),
          };
        } else {
          copy.omittedLineage[message] = link;
        }
      }
      if (!Object.keys(copy.omittedLineage).length) delete copy.omittedLineage;
    }
    out.encounters[target.id] = copy;
  }
  return out;
}
