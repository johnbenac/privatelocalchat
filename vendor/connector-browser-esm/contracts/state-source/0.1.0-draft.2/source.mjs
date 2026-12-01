// State source contract, draft 0.1.0-draft.2 (T816). PROVISIONAL, platform-owned, not a Cyberplanetary standard. Licence: AGPL-3.0-only.
// A consumer's view of a source it does not own: a SNAPSHOT that carries a frontier, DELTAS after a cursor with no gap, an explicit answer when a
// cursor is too old, a resync that never hides a break, and a staleness that is a comparison of cursors, never a clock. A change may carry the
// asserted actor the source recorded for it (`by`), passed through unchanged and never interpreted here.
// Pure: no network, clock, storage, randomness or timers. It names no application: the kinds of record are whatever a source declares.
export const CONTRACT = 'platform/state-source/1';
export const PHASES = ['empty', 'snapshot', 'current', 'behind', 'resyncing', 'lost'];
export const STALENESS = ['current', 'behind', 'unknown', 'broken', 'none'];
export const OPS = ['put', 'delete'];
export const OFFERS = ['snapshot', 'changes', 'head', 'fetch', 'resume', 'inspect'];
export const DELTA_SHAPES = ['full', 'pointer', 'mixed', 'none'];

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const WORD = /^[a-z][a-z0-9-]{0,47}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:~-]{0,127}$/;
const CURSOR = /^[A-Za-z0-9._:~-]{1,128}$/;
const err = (code, path, message) => ({code, path, message});
const key = (kind, id) => kind + '/' + id;
const clone = v => structuredClone(v);

// ---- what a source declares -------------------------------------------------------------------------------------------------------
export function validateDeclaration(d) {
  try {
    const e = [];
    if (!isObj(d)) return {ok: false, errors: [err('bad_declaration', '', 'a declaration is an object')]};
    for (const k of Object.keys(d)) if (!['contract', 'sourceId', 'kinds', 'delta', 'stream', 'resume', 'audience'].includes(k)) e.push(err('unknown_field', '/' + k, 'unknown field'));
    if (d.contract !== CONTRACT) e.push(err('unsupported_version', '/contract', 'contract must be ' + CONTRACT));
    if (typeof d.sourceId !== 'string' || !ID.test(d.sourceId)) e.push(err('bad_source_id', '/sourceId', 'sourceId is a short identifier'));
    if (!Array.isArray(d.kinds) || d.kinds.length === 0 || !d.kinds.every(k => typeof k === 'string' && WORD.test(k)) || new Set(d.kinds).size !== d.kinds.length) e.push(err('bad_kinds', '/kinds', 'kinds is a non-empty list of distinct lowercase words: the record kinds this source serves'));
    if (!DELTA_SHAPES.includes(d.delta)) e.push(err('bad_delta', '/delta', 'delta is full (every change carries the record), pointer (every change names the revision to fetch) mixed (a change does either), or none (snapshot only)'));
    if (typeof d.stream !== 'boolean') e.push(err('bad_stream', '/stream', 'stream states whether a live stream is offered'));
    if (!['from-cursor', 'none'].includes(d.resume)) e.push(err('bad_resume', '/resume', 'resume is from-cursor (changes after a cursor can be asked for) or none'));
    if (d.delta === 'none' && (d.stream !== false || d.resume !== 'none'))
      e.push(err('snapshot_only', '/delta', 'snapshot-only sources offer neither a stream nor cursor resume'));
    if (d.audience !== undefined && (typeof d.audience !== 'string' || !WORD.test(d.audience))) e.push(err('bad_audience', '/audience', 'audience is a lowercase word'));
    return {ok: e.length === 0, errors: e};
  } catch { return {ok: false, errors: [err('unreadable', '', 'the declaration could not be read')]}; }
}

// ---- messages from a source ---------------------------------------------------------------------------------------------------------
const checkRecord = (r, path, decl, e, {needData}) => {
  if (!isObj(r)) return e.push(err('bad_record', path, 'a record is an object'));
  if (typeof r.kind !== 'string' || !WORD.test(r.kind) || (decl && !decl.kinds.includes(r.kind))) e.push(err('unknown_kind', path + '/kind', 'kind is a word the source declared'));
  if (typeof r.id !== 'string' || !ID.test(r.id)) e.push(err('bad_id', path + '/id', 'id is a short identifier'));
  if (!Number.isSafeInteger(r.revision) || r.revision < (decl?.delta === 'none' ? 0 : 1)) e.push(err('bad_revision', path + '/revision', 'revision is a safe integer in the source profile supported range'));
  if (needData && !('data' in r)) e.push(err('missing_data', path + '/data', 'this message carries the record data'));
};

export function validateMessage(m, decl) {
  try {
    const e = [];
    if (!isObj(m) || typeof m.type !== 'string') return {ok: false, errors: [err('bad_message', '', 'a message is an object with a type')]};
    const cur = (x, p) => { if (typeof x !== 'string' || !CURSOR.test(x)) e.push(err('bad_cursor', p, 'a cursor is a short opaque string')); };
    const snapshotOnly = decl?.delta === 'none';
    if (snapshotOnly && !['snapshot', 'push-hint', 'lost', 'closed'].includes(m.type))
      return {ok: false, errors: [err('unsupported_message', '/type', 'snapshot-only sources do not send feed messages')]};
    switch (m.type) {
      case 'snapshot':
        if (snapshotOnly) {
          if ('frontier' in m || 'head' in m) e.push(err('unexpected_cursor', '', 'snapshot-only reads have no feed position'));
        } else { cur(m.frontier, '/frontier'); cur(m.head, '/head'); }
        if (m.kinds !== undefined && (!Array.isArray(m.kinds) || m.kinds.length === 0 || !m.kinds.every(k => typeof k === 'string' && WORD.test(k) && (!decl || decl.kinds.includes(k))) || new Set(m.kinds).size !== m.kinds.length)) e.push(err('bad_kinds', '/kinds', 'kinds is the selection this snapshot covers: a non-empty set of kinds the source declared'));
        if (Array.isArray(m.kinds) && Array.isArray(m.records) && m.records.some(r => isObj(r) && !m.kinds.includes(r.kind))) e.push(err('outside_selection', '/records', 'a record is outside the selection the snapshot states'));
        if (!Array.isArray(m.records)) e.push(err('bad_records', '/records', 'records is an array'));
        else { const seen = new Set(); m.records.forEach((r, i) => { checkRecord(r, '/records/' + i, decl, e, {needData: true}); if (isObj(r)) { const k = key(r.kind, r.id); if (seen.has(k)) e.push(err('duplicate_record', '/records/' + i, 'a record appears once in a snapshot')); seen.add(k); } }); }
        break;
      case 'changes':
        cur(m.after, '/after'); cur(m.next, '/next'); if (m.head !== undefined) cur(m.head, '/head');
        if (!Array.isArray(m.changes)) e.push(err('bad_changes', '/changes', 'changes is an array'));
        else m.changes.forEach((c, i) => {
          checkRecord(c, '/changes/' + i, decl, e, {needData: false});
          if (!isObj(c)) return;
          cur(c.cursor, '/changes/' + i + '/cursor');
          if (!OPS.includes(c.op)) e.push(err('bad_op', '/changes/' + i + '/op', 'op is put or delete'));
          if (c.op === 'delete' && 'data' in c) e.push(err('delete_with_data', '/changes/' + i, 'a delete carries no data'));
          if (c.op === 'put' && decl && decl.delta === 'full' && !('data' in c)) e.push(err('missing_data', '/changes/' + i + '/data', 'this source declared full deltas'));
          if (c.op === 'put' && decl && decl.delta === 'pointer' && 'data' in c) e.push(err('unexpected_data', '/changes/' + i + '/data', 'this source declared pointer deltas'));
          if ('fields' in c && (c.op !== 'put' || 'data' in c || !Array.isArray(c.fields) || !c.fields.every(f => typeof f === 'string' && f.length > 0 && f.length <= 64))) e.push(err('bad_fields', '/changes/' + i + '/fields', 'fields is an optional hint on a pointer put: the names of the fields that changed'));
          if ('by' in c && (typeof c.by !== 'string' || c.by.length === 0 || c.by.length > 128)) e.push(err('bad_attribution', '/changes/' + i + '/by', 'by is the asserted actor the source recorded: a short string, asserted by the source and passed through unchanged'));
        });
        break;
      case 'record': checkRecord(m, '', decl, e, {needData: true}); break;
      case 'head': cur(m.head, '/head'); break;
      case 'too-old': cur(m.after, '/after'); if (m.head !== undefined) cur(m.head, '/head'); break;
      case 'push-hint':
        if (!snapshotOnly || Object.keys(m).some(k => k !== 'type'))
          e.push(err('bad_hint', '', 'a snapshot-only push hint carries no record or position'));
        break;
      case 'lost': case 'closed': break;
      default: e.push(err('unknown_message', '/type', 'unknown message type'));
    }
    return {ok: e.length === 0, errors: e};
  } catch { return {ok: false, errors: [err('unreadable', '', 'the message could not be read')]}; }
}

// ---- the consumer's state and its reducer ----------------------------------------------------------------------------------------------
export function emptyState(sourceId) {
  return {sourceId, phase: 'empty', kinds: null, cursor: null, head: null, records: {}, gaps: [], resyncs: 0, lastCurrent: null};
}
const bad = (state, code, message) => ({ok: false, state, code, message});
const done = (state, extra = {}) => ({ok: true, state, ...extra});
const phaseFor = (cursor, head) => head === null || head === undefined ? 'behind' : cursor === head ? 'current' : 'behind';
const settle = (s, cursor, head) => { const h = head ?? s.head; const phase = phaseFor(cursor, h); return {...s, cursor, head: h, phase, lastCurrent: phase === 'current' ? cursor : s.lastCurrent}; };
const rec = (c, data, extra) => ({kind: c.kind, id: c.id, revision: c.revision, data, pending: false, deleted: false, by: typeof c.by === 'string' ? c.by : null, ...extra});

// reduce(state, message, {declaration}) -> {ok, state, ignored?, code?, message?}. Never throws; never changes its input; reads no clock.
export function reduce(state, m, opts) {
  try { return reduceInner(state, m, isObj(opts) ? opts.declaration : undefined); } catch { return {ok: false, state, code: 'bad_message', message: 'could not be read'}; }
}
function reduceInner(state, m, decl) {
  if (!isObj(state) || !PHASES.includes(state.phase)) return {ok: false, state, code: 'bad_message', message: 'not a consumer state'};
  const v = validateMessage(m, decl);
  if (!v.ok) return bad(state, 'bad_message', v.errors[0].code + ' ' + v.errors[0].path);
  const s = state;
  switch (m.type) {
    case 'snapshot': {
      // A snapshot replaces what the consumer holds. When the consumer already held a position, the break is RECORDED, never hidden.
      const records = {};
      for (const r of m.records) records[key(r.kind, r.id)] = rec(r, clone(r.data), {});
      if (decl?.delta === 'none') return done({...emptyState(s.sourceId), phase: 'snapshot', records,
        kinds: [...(m.kinds ?? decl.kinds)].sort()});
      const gaps = s.cursor !== null ? [...s.gaps, {kind: 'resync', from: s.cursor, to: m.frontier}] : s.gaps;
      return done(settle({...s, kinds: m.kinds ? [...m.kinds].sort() : decl ? [...decl.kinds].sort() : null, records, gaps, resyncs: s.cursor !== null ? s.resyncs + 1 : s.resyncs}, m.frontier, m.head));
    }
    case 'changes': {
      if (s.cursor === null) return bad(s, 'no-snapshot', 'changes before any snapshot');
      if (m.after !== s.cursor) return m.next === s.cursor ? done(s, {ignored: true, code: 'replay'}) : bad(s, 'cursor-mismatch', 'the batch does not follow the position held: resync');
      if (s.kinds && m.changes.some(c => !s.kinds.includes(c.kind))) return bad(s, 'outside-selection', 'a change is outside the selection this consumer holds');
      const records = {...s.records};
      for (const c of m.changes) {
        const k = key(c.kind, c.id), held = records[k];
        if (held && c.revision <= held.revision) continue;                                        // an older or equal revision never replaces a newer one
        if (c.op === 'delete') records[k] = rec(c, null, {deleted: true});
        else if ('data' in c) records[k] = rec(c, clone(c.data), {});
        else records[k] = rec(c, held && !held.deleted ? held.data : null, {pending: true});     // a pointer: the data is to be fetched
      }
      return done(settle({...s, records}, m.next, m.head));
    }
    case 'record': {
      const k = key(m.kind, m.id), held = s.records[k];
      if (!held || !held.pending) return done(s, {ignored: true, code: 'not-pending'});
      if (m.revision < held.revision) return done(s, {ignored: true, code: 'stale-fetch'});
      return done({...s, records: {...s.records, [k]: {kind: m.kind, id: m.id, revision: m.revision, data: clone(m.data), pending: false, deleted: false, by: held.by}}});
    }
    case 'head': return s.cursor === null ? bad(s, 'no-snapshot', 'head before any snapshot') : done(settle(s, s.cursor, m.head));
    case 'too-old': return s.cursor === null ? bad(s, 'no-snapshot', 'too-old before any snapshot') : done({...s, phase: 'resyncing', head: m.head ?? s.head});
    case 'push-hint': return done(s, {refresh: 'snapshot'});
    case 'lost': return done({...s, phase: 'lost'});
    case 'closed': return done({...s, phase: s.phase === 'resyncing' ? 'resyncing' : 'lost'});
    default: return bad(s, 'bad_message', 'unknown message');
  }
}

// What a caller may do next: an offer, never an instruction; nothing here happens by itself and no timer is involved.
export function offers(state, declaration) {
  const s = state, d = declaration;
  if (d?.delta === 'none') return ['snapshot'];
  switch (s.phase) {
    case 'empty': return ['snapshot'];
    case 'current': case 'behind': return [...(d && d.resume === 'from-cursor' ? ['changes'] : []), 'head', ...(Object.values(s.records).some(r => r.pending) ? ['fetch'] : []), ...(d && d.resume === 'none' ? ['snapshot'] : [])];
    case 'resyncing': return ['snapshot'];
    case 'lost': return [...(d && d.resume === 'from-cursor' && s.cursor !== null ? ['resume'] : []), 'snapshot', 'inspect'];
    default: return [];
  }
}
// Staleness is a comparison of cursors. `current` means the position held IS the head the source last reported; `behind` that the source reported a later head;
// `unknown` that the source cannot be reached; `broken` that continuity was lost and a resync is owed; `none` that nothing has been read.
export function staleness(state) {
  switch (state.phase) {
    case 'empty': return 'none';
    case 'current': return state.cursor !== null && state.cursor === state.head ? 'current' : 'behind';
    case 'behind': return 'behind';
    case 'resyncing': return 'broken';
    case 'lost': return 'unknown';
    default: return 'unknown';
  }
}
// Read-your-write: has the consumer observed at least this revision of a record? (A write returns the resulting revision; completion is observed, not claimed.)
export const observed = (state, kind, id, revision) => { const r = state.records[key(kind, id)]; return !!r && (state.cursor === null ? r.revision === revision : r.revision >= revision); };
export const view = state => Object.values(state.records).filter(r => !r.deleted).sort((a, b) => (a.kind + '/' + a.id).localeCompare(b.kind + '/' + b.id));
