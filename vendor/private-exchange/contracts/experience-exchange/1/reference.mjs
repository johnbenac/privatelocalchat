// Pure reconciliation reference. Durable storage and current authority come from the host.
import {MAX_FILE_BYTES, readSelectedReport} from '../../selected-report/1/reference.mjs';

export const FORMAT = 'cosmoshot/experience-exchange/1';
export const MAX_ENTRY_BYTES = 4 * 1024;
export const MAX_RESTORE_WITNESS_AGE_MS = 15 * 60 * 1000;
const ID = /^[A-Za-z0-9][A-Za-z0-9:._/+@~-]{0,299}$/u;
const SHA256 = /^sha256:[a-f0-9]{64}$/u;
const validId = value => typeof value === 'string' && ID.test(value);
const digest = value => typeof value === 'string' && SHA256.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => integer(value) && value > 0;
const exact = (value, keys) => value !== null && typeof value === 'object' &&
  !Array.isArray(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));
const refuse = code => ({ok: false, code});
const fields = ['format', 'stream', 'publisher', 'recipient', 'epoch', 'operationId',
  'position', 'kind', 'reportId', 'revision', 'previous', 'object', 'inReplyTo'];
const objectFields = ['sha256', 'byteCount'];
const anchorFields = ['stream', 'operationId', 'fingerprint'];
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});

async function sha256(bytes) {
  const result = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return 'sha256:' + Array.from(new Uint8Array(result), byte => byte.toString(16).padStart(2, '0')).join('');
}

function tuple(scope) {
  return [scope.stream, scope.publisher, scope.recipient, scope.epoch];
}

function validScope(scope) {
  return scope && [scope.stream, scope.publisher, scope.recipient].every(validId) && integer(scope.epoch);
}

function sameScope(a, b) {
  return tuple(a).every((value, index) => value === tuple(b)[index]);
}

function validEntry(entry) {
  return exact(entry, fields) && entry.format === FORMAT && validScope(entry) &&
    validId(entry.operationId) && validId(entry.reportId) && positive(entry.position) &&
    positive(entry.revision) && (entry.revision === 1 ? entry.previous === null : digest(entry.previous)) &&
    (entry.inReplyTo === null || exact(entry.inReplyTo, anchorFields) &&
      validId(entry.inReplyTo.stream) && validId(entry.inReplyTo.operationId) &&
      digest(entry.inReplyTo.fingerprint)) &&
    (entry.kind === 'put'
      ? exact(entry.object, objectFields) && digest(entry.object.sha256) &&
        positive(entry.object.byteCount) && entry.object.byteCount <= MAX_FILE_BYTES
      : entry.kind === 'tombstone' && entry.revision > 1 && entry.object === null &&
        entry.inReplyTo === null);
}

function canonicalEntry(entry) {
  return JSON.stringify(Object.fromEntries(fields.map(key => {
    let value = entry[key];
    if (key === 'object' && value !== null) {
      value = {sha256: value.sha256, byteCount: value.byteCount};
    }
    if (key === 'inReplyTo' && value !== null) {
      value = Object.fromEntries(anchorFields.map(name => [name, value[name]]));
    }
    return [key, value];
  })));
}

export function encodeExchangeEntry(entry) {
  if (!validEntry(entry)) throw new TypeError('Invalid experience-exchange entry');
  const bytes = encoder.encode(canonicalEntry(entry));
  if (bytes.byteLength > MAX_ENTRY_BYTES) throw new RangeError('Exchange metadata exceeds limit');
  return bytes;
}

export function readExchangeEntry(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_ENTRY_BYTES) return refuse('invalid-entry');
  try {
    const text = decoder.decode(bytes);
    const entry = JSON.parse(text);
    if (!validEntry(entry) || canonicalEntry(entry) !== text) return refuse('invalid-entry');
    return {ok: true, entry};
  } catch {
    return refuse('invalid-entry');
  }
}

function authorizationRefusal(scope, grant, action, now) {
  if (!validScope(grant) || !validId(grant.sourceSystem) ||
      !tuple(scope).slice(0, 3).every((value, index) => value === tuple(grant)[index]) ||
      !Array.isArray(grant.actions) || !grant.actions.includes(action) ||
      !integer(now) || !integer(grant.expiresAt)) return 'scope-refused';
  if (grant.epoch !== scope.epoch) return 'epoch-changed';
  if (grant.active !== true || now >= grant.expiresAt) return 'grant-inactive';
  return null;
}

export function emptyStream(scope) {
  if (!validScope(scope)) throw new TypeError('Invalid experience-exchange scope');
  const [stream, publisher, recipient, epoch] = tuple(scope);
  return {stream, publisher, recipient, epoch, position: 0, operations: new Map(), reports: new Map()};
}

// Per-recipient ordering. A producer may resubmit the original operation after losing the receipt.
export async function observeExchange(state, entry, {grant, now, bytes, replyAnchor} = {}) {
  if (!validEntry(entry)) return refuse('invalid-entry');
  if (!sameScope(state, entry)) return refuse('scope-refused');
  const blocked = authorizationRefusal(entry, grant, 'store', now);
  if (blocked) return refuse(blocked);
  if (entry.inReplyTo && (!exact(replyAnchor, anchorFields) ||
      !anchorFields.every(key => replyAnchor[key] === entry.inReplyTo[key]))) {
    return refuse('reply-anchor-refused');
  }
  entry = structuredClone(entry);

  const object = entry.object === null ? null : [entry.object.sha256, entry.object.byteCount];
  const anchor = entry.inReplyTo === null ? null : anchorFields.map(key => entry.inReplyTo[key]);
  const fingerprint = await sha256(encoder.encode(JSON.stringify([
    entry.format, ...tuple(entry), entry.operationId, entry.position, entry.kind,
    entry.reportId, entry.revision, entry.previous, object, anchor,
  ])));
  const previousOperation = state.operations.get(entry.operationId);
  if (previousOperation) {
    if (previousOperation.sourceSystem !== grant.sourceSystem) return refuse('artifact-scope-refused');
    if (previousOperation.fingerprint !== fingerprint) return refuse('operation-conflict');
    return {ok: true, state, receipt: previousOperation.receipt, replay: true};
  }
  if (entry.position <= state.position) return refuse('stale-position');
  if (entry.position !== state.position + 1) return refuse('position-gap');

  const prior = state.reports.get(entry.reportId);
  if (prior?.deleted || entry.revision !== (prior?.revision ?? 0) + 1 ||
      entry.previous !== (prior?.digest ?? null)) return refuse('revision-conflict');
  let reportState;
  if (entry.kind === 'put') {
    if (!(bytes instanceof Uint8Array)) return refuse('artifact-unavailable');
    if (bytes.byteLength !== entry.object.byteCount) return refuse('artifact-integrity');
    const snapshot = Uint8Array.from(bytes);
    if (await sha256(snapshot) !== entry.object.sha256) {
      return refuse('artifact-integrity');
    }
    const checked = await readSelectedReport(snapshot, {recipient: entry.recipient, previous: prior});
    if (!checked.ok) return refuse('artifact-refused');
    const report = checked.report;
    if (report.id !== entry.reportId || report.revision !== entry.revision ||
        report.previous !== entry.previous || report.source.system !== grant.sourceSystem ||
        report.audience.length !== 1 || report.audience[0] !== entry.recipient) {
      return refuse('artifact-scope-refused');
    }
    reportState = {id: report.id, revision: report.revision, digest: report.integrity.digest,
      source: {system: report.source.system, encounter: report.source.encounter}, deleted: false};
  } else {
    if (prior.source.system !== grant.sourceSystem) return refuse('artifact-scope-refused');
    reportState = {...prior, revision: entry.revision, deleted: true};
  }

  const receipt = Object.freeze({kind: 'storage-receipt', operationId: entry.operationId,
    position: entry.position, fingerprint});
  const operations = new Map(state.operations);
  operations.set(entry.operationId, {fingerprint, receipt, sourceSystem: grant.sourceSystem,
    reportId: entry.reportId, revision: entry.revision, deleted: reportState.deleted,
    object: entry.object});
  const reports = new Map(state.reports);
  reports.set(entry.reportId, reportState);
  return {ok: true, state: {...state, position: entry.position, operations, reports}, receipt, replay: false};
}

function knownOperation(state, receipt, sourceSystem) {
  const kept = state.operations.get(receipt?.operationId);
  if (!kept || kept.sourceSystem !== sourceSystem ||
      !exact(receipt, ['kind', 'operationId', 'position', 'fingerprint']) ||
      !Object.keys(kept.receipt).every(key => kept.receipt[key] === receipt[key])) {
    return null;
  }
  return kept;
}

function isCurrentArtifact(state, kept) {
  const report = state.reports.get(kept.reportId);
  return !kept.deleted && !report.deleted && report.revision === kept.revision;
}

export async function inspectExchangeArtifact(state, receipt, {grant, now, bytes} = {}) {
  const blocked = authorizationRefusal(state, grant, 'read', now);
  if (blocked) return refuse(blocked);
  const kept = knownOperation(state, receipt, grant.sourceSystem);
  if (!kept) return refuse('unknown-receipt');
  if (!isCurrentArtifact(state, kept)) return refuse('artifact-withdrawn');
  if (!(bytes instanceof Uint8Array)) return refuse('artifact-unavailable');
  if (bytes.byteLength !== kept.object.byteCount) return refuse('artifact-integrity');
  const snapshot = Uint8Array.from(bytes);
  if (await sha256(snapshot) !== kept.object.sha256) return refuse('artifact-integrity');
  const checked = await readSelectedReport(snapshot, {recipient: state.recipient});
  if (!checked.ok) return refuse('artifact-refused');
  return {ok: true, kind: 'artifact-inspected', standing: 'reported', report: checked.report};
}

export function decideExchange(state, receipt, {grant, now, receiverAvailable, decision, bytesVerified} = {}) {
  const blocked = authorizationRefusal(state, grant, 'admit', now);
  if (blocked) return refuse(blocked);
  const kept = knownOperation(state, receipt, grant.sourceSystem);
  if (!kept) return refuse('unknown-receipt');
  if (receiverAvailable !== true) return {ok: true, kind: 'receiver-unavailable'};
  if (!['accepted', 'refused', 'withdrawn'].includes(decision)) return refuse('invalid-decision');
  if (isCurrentArtifact(state, kept) === (decision === 'withdrawn')) return refuse('artifact-withdrawn');
  if (decision === 'accepted' && bytesVerified !== kept.object.sha256) {
    return refuse('artifact-unverified');
  }
  return {ok: true, kind: 'receiver-decision', operationId: receipt.operationId,
    position: receipt.position, fingerprint: receipt.fingerprint, decision};
}

export function openExchange(state, checkpoint, {grant, now, firstRetained} = {}) {
  const blocked = authorizationRefusal(state, grant, 'read', now);
  if (blocked) return refuse(blocked);
  if (!validScope(checkpoint?.scope) || !sameScope(checkpoint.scope, state) ||
      !integer(checkpoint.position) || !positive(firstRetained) || firstRetained > state.position + 1) {
    return refuse('invalid-cursor');
  }
  if (checkpoint.position > state.position) return refuse('cursor-ahead');
  if (checkpoint.position + 1 < firstRetained) return refuse('cursor-too-old');
  return {ok: true, kind: 'cursor-open', nextPosition: checkpoint.position + 1};
}

// The host supplies its own already-durable local decision, never a remote claim of admission.
export function advanceExchangeCursor(state, checkpoint, receipt, settled, context = {}) {
  const open = openExchange(state, checkpoint, context);
  if (!open.ok) return open;
  const blocked = authorizationRefusal(state, context.grant, 'admit', context.now);
  if (blocked) return refuse(blocked);
  const kept = knownOperation(state, receipt, context.grant.sourceSystem);
  if (!kept) return refuse('unknown-receipt');
  if (receipt.position !== open.nextPosition) return refuse('cursor-order');
  if (!settled?.ok || settled.kind !== 'receiver-decision' ||
      !['accepted', 'refused', 'withdrawn'].includes(settled.decision) ||
      !['operationId', 'position', 'fingerprint'].every(key => settled[key] === receipt[key])) {
    return refuse('receiver-outcome-unconfirmed');
  }
  return {ok: true, checkpoint: {...checkpoint, position: receipt.position}};
}

// Check against a separately obtained trusted live frontier. Adapters must also
// reconcile actual artifact bytes and outcomes before making a restored store writable.
export function verifyExchangeFrontier({scope, position, receipt}, witness, {grant, now} = {}) {
  if (!validScope(scope)) return refuse('scope-refused');
  const blocked = authorizationRefusal(scope, grant, 'restore', now);
  if (blocked) return refuse(blocked);
  if (!validScope(witness?.scope) || !sameScope(scope, witness.scope) ||
      !integer(witness.observedAt) || now < witness.observedAt ||
      now - witness.observedAt > MAX_RESTORE_WITNESS_AGE_MS ||
      !integer(position) || witness.position !== position) {
    return refuse('restore-frontier-unproven');
  }
  if (position === 0) {
    if (receipt !== null || witness.receipt !== null) return refuse('restore-frontier-unproven');
  } else if (!exact(receipt, ['kind', 'operationId', 'position', 'fingerprint']) ||
      !exact(witness.receipt, ['kind', 'operationId', 'position', 'fingerprint']) ||
      receipt.kind !== 'storage-receipt' || receipt.position !== position ||
      !validId(receipt.operationId) || !digest(receipt.fingerprint) ||
      !Object.keys(receipt).every(key => receipt[key] === witness.receipt[key])) {
    return refuse('restore-frontier-unproven');
  }
  return {ok: true, kind: 'frontier-matched'};
}
