import { projectPortableEncounters, validatePortableEncounters } from './portable-encounters.mjs';

const KINDS = ['encounters', 'participants', 'events'];
const occurrenceKey = event => JSON.stringify([event.occ.source, event.occ.id]);

// Called on the authoritative ledger inside the thread writer. Portable
// projections never replace existing local authority and never add holders.
export function planEncounterRestore(ledger, currentThreads, incoming, incomingThreads) {
  const records = validatePortableEncounters(incoming, incomingThreads);
  const inputThreads = new Set(incomingThreads.map(thread => thread.id));
  const standaloneIds = new Set(Object.values(records.encounters).filter(item => item.thread === null).map(item => item.id));
  const current = projectPortableEncounters(ledger, currentThreads.filter(thread => inputThreads.has(thread.id)), {
    includeStandalone: true,
    standaloneIds,
  });
  const occurrences = new Map(Object.values(ledger.events).map(event => [occurrenceKey(event), event.id]));
  const next = { ...ledger };
  for (const kind of KINDS) {
    const entries = new Map(Object.entries(ledger[kind]));
    for (const [id, record] of Object.entries(records[kind])) {
      if (entries.has(id)) {
        if (JSON.stringify(current[kind][id]) !== JSON.stringify(record)) {
          throw new Error('A different conversation record already uses this identity.');
        }
        continue;
      }
      if (kind === 'events' && occurrences.has(occurrenceKey(record))) {
        throw new Error('A different event already holds this occurrence.');
      }
      entries.set(id, record);
    }
    next[kind] = Object.fromEntries(entries);
  }
  return next;
}
