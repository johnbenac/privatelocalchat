// Connector contract, draft 0.1.0-draft.1 (T816). PROVISIONAL, platform-owned, not a Cyberplanetary standard. Licence: AGPL-3.0-only.
// A connector reads SELECTED private material (files, a metadata query, a live feed) as a state source and hands each new revision to an application's own
// cognition boundary as an OBSERVATION. It never uploads, never writes the source, never writes memory and never interprets: mapping is the application's.
// Pure: no network, clock, storage, filesystem or randomness. Built on the accepted state-source reducer (snapshot + frontier, deltas by cursor, too-old resync).
import {reduce, emptyState, staleness, validateDeclaration, CONTRACT as STATE_SOURCE} from '../../state-source/0.1.0-draft.2/source.mjs';

export const CONTRACT = 'platform/connector/1';
export const CLASSES = ['files', 'query', 'feed'];
export const OWNERS = ['plc', 'cosmogenitor', 'sonalon', 'cp'];       // who may own a mapping; the connector never runs one
export const STANDING = 'observation';                                 // the only standing a connector can give a record
const WORD = /^[a-z][a-z0-9-]{0,47}$/, ID = /^[A-Za-z0-9][A-Za-z0-9._:~-]{0,127}$/;
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const err = (code, path, message) => ({code, path, message});
const result = e => ({ok: e.length === 0, errors: e});

// A descriptor: what a source is, who may see it, and that it is read-only. `declaration` is the state-source declaration the source keeps.
// `material` kinds are read-only source material; a connector has no writable kinds (writable state belongs to the application).
export function validateDescriptor(d) {
  const e = [];
  try {
    if (!isObj(d)) return result([err('bad_descriptor', '', 'a descriptor is an object')]);
    for (const k of Object.keys(d)) if (!['contract', 'sourceId', 'class', 'audience', 'access', 'upload', 'declaration'].includes(k)) e.push(err('unknown_field', '/' + k, 'unknown field'));
    if (d.contract !== CONTRACT) e.push(err('unsupported_version', '/contract', 'contract must be ' + CONTRACT));
    if (typeof d.sourceId !== 'string' || !ID.test(d.sourceId)) e.push(err('bad_source_id', '/sourceId', 'sourceId is a short identifier'));
    if (!CLASSES.includes(d.class)) e.push(err('bad_class', '/class', 'class is files, query or feed'));
    if (typeof d.audience !== 'string' || !WORD.test(d.audience)) e.push(err('bad_audience', '/audience', 'audience is required: a lowercase word naming who the data is for'));
    if (d.access !== 'read') e.push(err('not_read_only', '/access', 'a connector reads; writable application state is not a connector kind'));
    if (d.upload !== false) e.push(err('upload_not_refused', '/upload', 'upload must be false: private data is never sent to a catalog or first-party service'));
    const v = validateDeclaration(d.declaration);
    if (!v.ok) e.push(...v.errors.map(x => err(x.code, '/declaration' + x.path, x.message)));
    else {
      if (d.declaration.contract !== STATE_SOURCE) e.push(err('unsupported_version', '/declaration/contract', 'declaration must be ' + STATE_SOURCE));
      if (d.declaration.sourceId !== d.sourceId) e.push(err('source_mismatch', '/declaration/sourceId', 'the declaration names the same source'));
      if (d.class === 'feed' && !d.declaration.stream) e.push(err('feed_without_stream', '/declaration/stream', 'a live feed declares a stream'));
    }
  } catch { return result([err('unreadable', '', 'the descriptor could not be read')]); }
  return result(e);
}

// A saved selection and mapping policy: which kinds and fields an application selected from one source, for which audience. `mapping` names an
// application-owned transformation; the connector routes to it by name and never looks inside.
export function validatePolicy(p, descriptor) {
  const e = [];
  try {
    if (!isObj(p)) return result([err('bad_policy', '', 'a policy is an object')]);
    for (const k of Object.keys(p)) if (!['policyId', 'sourceId', 'revision', 'audience', 'select', 'mapping'].includes(k)) e.push(err('unknown_field', '/' + k, 'unknown field'));
    if (typeof p.policyId !== 'string' || !ID.test(p.policyId)) e.push(err('bad_policy_id', '/policyId', 'policyId is a short identifier'));
    if (!Number.isSafeInteger(p.revision) || p.revision < 1) e.push(err('bad_revision', '/revision', 'revision is a positive integer; a change of selection is a new revision'));
    if (typeof p.sourceId !== 'string' || !ID.test(p.sourceId)) e.push(err('bad_source_id', '/sourceId', 'sourceId is a short identifier'));
    if (typeof p.audience !== 'string' || !WORD.test(p.audience)) e.push(err('bad_audience', '/audience', 'audience is a lowercase word'));
    const s = p.select;
    if (!isObj(s) || !Array.isArray(s.kinds) || s.kinds.length === 0 || !s.kinds.every(k => typeof k === 'string' && WORD.test(k))) e.push(err('bad_selection', '/select/kinds', 'select.kinds names at least one kind'));
    else {
      if (s.fields !== undefined && (!isObj(s.fields) || Object.entries(s.fields).some(([k, f]) => !s.kinds.includes(k) || !Array.isArray(f) || !f.every(x => typeof x === 'string' && x.length > 0 && x.length <= 64)))) e.push(err('bad_fields', '/select/fields', 'select.fields maps a selected kind to the field names kept'));
      for (const k of Object.keys(s)) if (!['kinds', 'fields'].includes(k)) e.push(err('unknown_field', '/select/' + k, 'unknown field'));
    }
    if (!isObj(p.mapping) || !OWNERS.includes(p.mapping.owner) || typeof p.mapping.name !== 'string' || !ID.test(p.mapping.name)) e.push(err('bad_mapping', '/mapping', 'mapping names an application owner (' + OWNERS.join(', ') + ') and a transformation that owner holds'));
    if (descriptor) {
      if (p.sourceId !== descriptor.sourceId) e.push(err('source_mismatch', '/sourceId', 'the policy is for another source'));
      if (p.audience !== descriptor.audience) e.push(err('audience_mismatch', '/audience', 'the policy audience must equal the source audience'));
      if (isObj(s) && Array.isArray(s.kinds) && !s.kinds.every(k => descriptor.declaration.kinds.includes(k))) e.push(err('unknown_kind', '/select/kinds', 'a selected kind the source did not declare'));
    }
  } catch { return result([err('unreadable', '', 'the policy could not be read')]); }
  return result(e);
}

// Filter BEFORE anything else sees a record: only selected kinds, only selected fields. Returns a copy.
export function select(record, policy) {
  if (!policy.select.kinds.includes(record.kind)) return null;
  const keep = policy.select.fields?.[record.kind];
  const data = record.data === null || record.data === undefined ? null : structuredClone(record.data);
  if (keep && isObj(data)) for (const k of Object.keys(data)) if (!keep.includes(k)) delete data[k];
  return {...record, data};
}

// The envelope handed to the application. It states where the record came from, how fresh the connection is, and that it is an observation, never memory.
export function observation(record, descriptor, policy, status, extra = {}) {
  return {
    type: 'observation', standing: STANDING, sourceId: descriptor.sourceId, audience: descriptor.audience, policyId: policy.policyId, policyRevision: policy.revision,
    kind: record.kind, id: record.id, revision: record.revision, deleted: !!record.deleted, ...(record.by ? {by: record.by} : {}),
    ...(isObj(record.data) && typeof record.data.time === 'string' ? {sourceTime: record.data.time} : {}),       // asserted by the source, passed through
    freshness: status.staleness, continuity: status.gaps > 0 ? 'resynced' : 'unbroken', ...extra,
    data: record.data,
  };
}
export function validateObservation(o) {
  const e = [];
  if (!isObj(o) || o.type !== 'observation') return result([err('bad_observation', '', 'an observation is an object with type observation')]);
  if (o.standing !== STANDING) e.push(err('wrong_standing', '/standing', 'a connector gives only the standing ' + STANDING + ': memory, canon and history are the application\'s to make'));
  for (const k of ['sourceId', 'audience', 'policyId', 'kind', 'id']) if (typeof o[k] !== 'string') e.push(err('missing_' + k, '/' + k, k + ' is required'));
  if (!Number.isSafeInteger(o.revision)) e.push(err('missing_revision', '/revision', 'revision is required'));
  if (!['current', 'behind', 'unknown', 'broken', 'none'].includes(o.freshness)) e.push(err('missing_freshness', '/freshness', 'freshness is required'));
  return result(e);
}

// The consumer side of one selected source. State is plain JSON (`save`), kept by the host; nothing here stores anything.
export function connect(descriptor, policy) {
  const dv = validateDescriptor(descriptor); if (!dv.ok) throw new Error('descriptor: ' + dv.errors[0].code);
  const pv = validatePolicy(policy, descriptor); if (!pv.ok) throw new Error('policy: ' + pv.errors[0].code);
  const decl = descriptor.declaration;
  let state = emptyState(descriptor.sourceId); let delivered = {};   // delivered[kind/id] = highest revision already given out
  const status = () => ({phase: state.phase, staleness: staleness(state), cursor: state.cursor, head: state.head, gaps: state.gaps.length, resyncs: state.resyncs});
  const api = {
    descriptor, policy,
    status, state: () => structuredClone(state), gaps: () => structuredClone(state.gaps),
    // Feed one message from the source. Returns {ok, code?, observations}: observations are only revisions NOT given out before, after the selection filter.
    // A replayed batch gives none. A snapshot after a break gives the records that differ from what was delivered, marked `afterGap`; it never invents the changes between.
    receive(message) {
      const before = state, r = reduce(state, message, {declaration: decl});
      if (!r.ok) return {ok: false, code: r.code, message: r.message, observations: []};
      state = r.state;
      if (r.ignored || r.refresh) return {ok: true, ignored: r.ignored, code: r.code, observations: []};
      const gapped = state.gaps.length > before.gaps.length;
      const st = status(), out = [];
      for (const rec of Object.values(state.records)) {
        if (rec.pending) continue;
        const k = rec.kind + '/' + rec.id;
        if ((delivered[k] ?? 0) >= rec.revision) continue;
        const sel = select(rec, policy); if (!sel) continue;
        delivered[k] = rec.revision;
        out.push(observation(sel, descriptor, policy, st, gapped ? {afterGap: true} : {}));
      }
      out.sort((a, b) => a.revision - b.revision || (a.kind + a.id).localeCompare(b.kind + b.id));
      // After a break, a record the consumer held that the new snapshot no longer has is REPORTED as absent; no delete is invented for it.
      const absent = gapped ? Object.keys(before.records).filter(k => !(k in state.records)).sort() : [];
      return {ok: true, observations: out, ...(gapped ? {gap: state.gaps.at(-1), absent} : {})};
    },
    // The source went away. Nothing is invented: the phase says so and staleness is 'unknown'.
    lost() { state = reduce(state, {type: 'lost'}, {declaration: decl}).state; return status(); },
    save: () => JSON.stringify({state, delivered}),
    load(text) { const s = JSON.parse(text); state = s.state; delivered = s.delivered; return status(); },
  };
  return Object.freeze(api);
}

// An application's cognition boundary admits (or refuses) each observation as it chooses. Without one nothing is delivered: byte receipt alone becomes no record.
export function deliver(observations, cognition) {
  if (!cognition || typeof cognition.admit !== 'function') throw new Error('no-cognition-boundary');
  return observations.map(o => { const v = validateObservation(o); if (!v.ok) throw new Error(v.errors[0].code); return cognition.admit(o); });
}
// Route an observation to the application-owned transformation the policy names. The connector does not run anything it does not find in the registry.
export function route(o, policy, registry) {
  const fn = registry?.[policy.mapping.owner]?.[policy.mapping.name];
  if (typeof fn !== 'function') throw new Error('mapping-not-held: ' + policy.mapping.owner + '/' + policy.mapping.name);
  return fn(structuredClone(o));
}
