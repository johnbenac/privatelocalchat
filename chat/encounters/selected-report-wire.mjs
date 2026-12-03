const encoder = new TextEncoder();
export const FORMAT = 'cosmoshot/selected-report/1';
export const MAX_FILE_BYTES = 512 * 1024;
const MAX_PARTICIPANTS = 64;
const MAX_EVENTS = 256;
const MAX_TEXT_BYTES = 32 * 1024;
const MAX_ID = 300;
const MAX_DEPTH = 12;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9:._/+@~-]*$/;
const enumOf = (...values) => value => values.includes(value);
const participantKind = enumOf('human', 'agent', 'tool');
const eventStanding = enumOf('recorded', 'reported', 'correction', 'continued',
  'revised', 'regenerated', 'retried', 'derived');
const expression = enumOf('person', 'model', 'prepared', 'tool', 'external');
const modality = enumOf('text', 'voice-transcript', 'supplied-audio', 'derived-text');
const outcome = enumOf('complete', 'stopped', 'failed', 'length', 'interrupted', 'received');
const sourceAudience = enumOf('encounter', 'list');
const omissionReason = enumOf('not-selected', 'outside-audience', 'private',
  'unsupported-modality', 'unavailable-content', 'unavailable-lineage');

class Refusal extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function requireThat(condition, code) {
  if (!condition) throw new Refusal(code);
}

const isId = value => typeof value === 'string' && value.length <= MAX_ID && ID.test(value);
const isDigest = value => typeof value === 'string' && DIGEST.test(value);
const isCounter = value => Number.isSafeInteger(value) && value >= 0;
const isPositive = value => isCounter(value) && value > 0;
const allIn = (values, set) => values.every(value => set.has(value));

function object(value, fields, code = 'shape') {
  requireThat(value !== null && typeof value === 'object' && !Array.isArray(value), code);
  requireThat(Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null, code);
  const keys = Reflect.ownKeys(value);
  requireThat(keys.length === fields.length && fields.every(field => {
    const descriptor = Object.getOwnPropertyDescriptor(value, field);
    return descriptor?.enumerable && Object.hasOwn(descriptor, 'value');
  }), code);
}

function list(value, {min = 0, max, item, code = 'shape'}) {
  requireThat(Array.isArray(value) && value.length >= min && value.length <= max, code);
  requireThat(value.every(item), code);
}

function ids(value, code, min = 0) {
  list(value, {min, max: MAX_PARTICIPANTS, item: isId, code});
  requireThat(new Set(value).size === value.length, code);
}

// Shape validation bounds the tree before the canonical encoder visits it.
function canonical(value, depth = 0) {
  requireThat(depth <= MAX_DEPTH, 'shape');
  if (typeof value === 'string') {
    requireThat(!/[\uD800-\uDFFF]/u.test(value), 'unicode');
    return JSON.stringify(value);
  }
  if (value === null || typeof value === 'boolean' || Number.isSafeInteger(value)) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(item => canonical(item, depth + 1)).join(',') + ']';
  return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key], depth + 1)).join(',') + '}';
}

async function digestBytes(bytes) {
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return 'sha256:' + Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('');
}

/** Digest the exact included text bytes, without normalization or a trailing newline. */
export async function digestText(text) {
  requireThat(typeof text === 'string' && text.length <= MAX_TEXT_BYTES &&
    !/[\uD800-\uDFFF]/u.test(text), 'content');
  const bytes = encoder.encode(text);
  requireThat(bytes.byteLength <= MAX_TEXT_BYTES, 'content');
  return digestBytes(bytes);
}

function validateShape(report, expectedRecipient) {
  requireThat(report?.format === FORMAT, 'unsupported-format');
  object(report, ['format', 'id', 'revision', 'previous', 'source', 'audience', 'participants',
    'events', 'omissions', 'integrity']);
  requireThat(isId(report.id) && isPositive(report.revision), 'revision');
  requireThat(report.revision === 1 ? report.previous === null : isDigest(report.previous), 'revision');
  object(report.source, ['system', 'encounter', 'revision'], 'source');
  requireThat(Object.values(report.source).every(isId), 'source');
  ids(report.audience, 'audience', 1);
  requireThat(isId(expectedRecipient) && report.audience.includes(expectedRecipient), 'outside-audience');

  const people = new Map();
  const requiredPeople = new Set(report.audience);
  list(report.participants, {min: 1, max: MAX_PARTICIPANTS, item: person => {
    object(person, ['id', 'kind', 'standing', 'individualId'], 'attribution');
    requireThat(isId(person.id) && participantKind(person.kind) && isId(person.standing) &&
      !['unknown', 'unresolved', 'legacy'].includes(person.standing.toLowerCase()) &&
      (person.individualId === null || isId(person.individualId)), 'attribution');
    requireThat(!people.has(person.id), 'attribution');
    people.set(person.id, person);
    return true;
  }, code: 'attribution'});
  requireThat(allIn(report.audience, people), 'attribution');

  const priorEvents = new Map();
  const occurrences = new Set();
  let omittedAudio = 0;
  let omittedText = 0;
  list(report.events, {min: 1, max: MAX_EVENTS, item: event => {
    object(event, ['id', 'occ', 'speaker', 'audience', 'sourceAudience', 'standing', 'expression',
      'modality', 'outcome', 'content', 'clock', 'corrects', 'supersedes', 'derivedFrom', 'causes']);
    requireThat(isId(event.id) && !priorEvents.has(event.id), 'duplicate-event');
    object(event.occ, ['source', 'id', 'digest'], 'occurrence');
    requireThat(isId(event.occ.source) && isId(event.occ.id) && isDigest(event.occ.digest), 'occurrence');
    const occurrenceKey = JSON.stringify([event.occ.source, event.occ.id]);
    requireThat(!occurrences.has(occurrenceKey), 'duplicate-occurrence');
    occurrences.add(occurrenceKey);
    requireThat(people.has(event.speaker) && eventStanding(event.standing), 'attribution');
    requireThat(expression(event.expression) && modality(event.modality) && outcome(event.outcome), 'shape');
    ids(event.audience, 'audience', 1);
    const eventAudience = new Set(event.audience);
    requireThat(sourceAudience(event.sourceAudience) && eventAudience.size === report.audience.length &&
      allIn(report.audience, eventAudience), 'audience-widened');
    requiredPeople.add(event.speaker);
    object(event.clock, ['domain', 'position'], 'clock');
    requireThat(isId(event.clock.domain) && isCounter(event.clock.position), 'clock');

    ids(event.derivedFrom, 'lineage');
    ids(event.causes, 'lineage');
    const references = [...event.derivedFrom, ...event.causes];
    for (const link of [event.corrects, event.supersedes]) {
      requireThat(link === null || isId(link), 'lineage');
      if (link !== null) references.push(link);
    }
    requireThat(event.standing !== 'correction' || event.corrects !== null, 'lineage');
    requireThat((event.standing !== 'derived' && event.modality !== 'derived-text') ||
      event.derivedFrom.length > 0, 'lineage');
    for (const id of references) {
      const original = priorEvents.get(id);
      requireThat(original, 'lineage');
      if (original.domain === event.clock.domain) {
        requireThat(original.position < event.clock.position, 'lineage');
      }
    }
    if (event.modality === 'supplied-audio') {
      omittedAudio++;
      requireThat(event.content === null, 'content');
    } else if (event.content === null) {
      omittedText++;
      requireThat(event.modality !== 'derived-text', 'content');
    } else {
      object(event.content, ['text', 'digest'], 'content');
      requireThat(typeof event.content.text === 'string' && event.content.text.length <= MAX_TEXT_BYTES &&
        encoder.encode(event.content.text).byteLength <= MAX_TEXT_BYTES && isDigest(event.content.digest), 'content');
    }
    priorEvents.set(event.id, event.clock);
    return true;
  }});
  requireThat(people.size === requiredPeople.size, 'unselected-participant');

  const omissions = new Map();
  list(report.omissions, {max: 6, item: omission => {
    object(omission, ['reason', 'count'], 'omissions');
    requireThat(omissionReason(omission.reason) && isPositive(omission.count) &&
      !omissions.has(omission.reason), 'omissions');
    omissions.set(omission.reason, omission.count);
    return true;
  }, code: 'omissions'});
  requireThat((omissions.get('unsupported-modality') ?? 0) >= omittedAudio &&
    (omissions.get('unavailable-content') ?? 0) >= omittedText, 'omissions');
  object(report.integrity, ['algorithm', 'digest'], 'integrity');
  requireThat(report.integrity.algorithm === 'sha256' && isDigest(report.integrity.digest), 'integrity');
}

async function validateDigests(report) {
  const {integrity, ...payload} = report;
  requireThat(await digestBytes(encoder.encode(canonical(payload))) === integrity.digest, 'integrity');
  for (const event of report.events) {
    if (event.content) {
      requireThat(await digestText(event.content.text) === event.content.digest, 'content-digest');
    }
  }
}

/** Inspect exact file bytes under a caller-selected recipient, with optional trusted revision state. */
export async function readSelectedReport(bytes, {recipient, previous} = {}) {
  try {
    requireThat(bytes instanceof Uint8Array && bytes.byteLength > 0 &&
      bytes.byteLength <= MAX_FILE_BYTES, 'file-limit');
    const decoded = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
    const text = decoded.endsWith('\n') ? decoded.slice(0, -1) : decoded;
    let report;
    try { report = JSON.parse(text); } catch { throw new Refusal('malformed'); }
    validateShape(report, recipient);
    requireThat(canonical(report) === text, 'noncanonical');
    await validateDigests(report);
    if (previous !== undefined) {
      requireThat(previous && report.id === previous.id && isPositive(previous.revision) &&
        isDigest(previous.digest) && report.revision === previous.revision + 1 &&
        report.previous === previous.digest && report.source.system === previous.source?.system &&
        report.source.encounter === previous.source?.encounter, 'revision-conflict');
    }
    return {ok: true, standing: 'reported', report};
  } catch (error) {
    return {ok: false, code: error instanceof Refusal ? error.code : 'invalid-file'};
  }
}

/** Encode a deliberately projected report. No audience projection or permission is inferred here. */
export async function encodeSelectedReport(payload, {recipient} = {}) {
  object(payload, ['format', 'id', 'revision', 'previous', 'source', 'audience', 'participants',
    'events', 'omissions']);
  const placeholder = {algorithm: 'sha256', digest: 'sha256:' + '0'.repeat(64)};
  validateShape({...payload, integrity: placeholder}, recipient);
  const canonicalPayload = encoder.encode(canonical(payload));
  requireThat(canonicalPayload.byteLength <= MAX_FILE_BYTES, 'file-limit');
  const integrity = {...placeholder, digest: await digestBytes(canonicalPayload)};
  // Take a snapshot before the first await, so a caller mutation cannot change the hashed file.
  const report = {...JSON.parse(new TextDecoder().decode(canonicalPayload)), integrity};
  const bytes = encoder.encode(canonical(report) + '\n');
  const checked = await readSelectedReport(bytes, {recipient});
  requireThat(checked.ok, checked.code);
  return bytes;
}
