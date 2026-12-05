// Native recipient for the pinned T1922 selected mailbox profile.
// The application owns durable local effects and decides when to attest them.
import { MAX_FILE_BYTES, readSelectedReport } from './selected-report-wire.mjs';

const FORMAT = 'cosmoshot/experience-exchange/1';
const MAX_OPERATIONS = 128;
const MAX_ENTRY_BYTES = 4096;
const MAX_JSON_BYTES = MAX_OPERATIONS * (MAX_ENTRY_BYTES + 1024);
const ID = /^[A-Za-z0-9][A-Za-z0-9:._/+@~-]{0,299}$/u;
const DIGEST = /^sha256:[a-f0-9]{64}$/u;
const TOKEN = /^[\x21-\x7e]{1,8192}$/u;
const SCOPE = ['stream', 'publisher', 'recipient', 'epoch'];
const ENTRY = ['format', ...SCOPE, 'operationId', 'position', 'kind', 'reportId', 'revision', 'previous', 'object', 'inReplyTo'];
const ANCHOR = ['stream', 'operationId', 'fingerprint'];
const RECEIPT = ['operationId', 'position', 'fingerprint'];
const DECISIONS = ['accepted', 'refused', 'withdrawn'];
const encoder = new TextEncoder();

const id = value => typeof value === 'string' && ID.test(value);
const digest = value => typeof value === 'string' && DIGEST.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => integer(value) && value !== 0;
const exact = (record, keys) => record !== null && typeof record === 'object' &&
  !Array.isArray(record) && Object.keys(record).length === keys.length &&
  keys.every(key => Object.hasOwn(record, key));
const equal = (a, b, keys) => keys.every(key => a?.[key] === b?.[key]);

function fail(code, status) {
  throw Object.assign(new Error('Experience mailbox: ' + code), { code, status });
}

function check(value, code = 'invalid-response') {
  if (!value) fail(code);
}

async function hash(bytes) {
  const result = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return 'sha256:' + Array.from(new Uint8Array(result), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function boundedBytes(response, limit) {
  const reader = response.body?.getReader();
  check(reader);
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      check(size <= limit, 'response-too-large');
      chunks.push(value);
    }
  } finally {
    reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

async function readJson(response, limit = MAX_JSON_BYTES) {
  check(/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? ''));
  const bytes = await boundedBytes(response, limit);
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { fail('invalid-response'); }
}

function checkEntry(entry, scope) {
  check(exact(entry, ENTRY) && entry.format === FORMAT && equal(entry, scope, SCOPE) &&
    [entry.stream, entry.publisher, entry.recipient].every(id) && integer(entry.epoch) &&
    id(entry.operationId) && id(entry.reportId) && positive(entry.position) && entry.position <= MAX_OPERATIONS &&
    positive(entry.revision) && entry.revision <= entry.position &&
    (entry.revision === 1 ? entry.previous === null : digest(entry.previous)));
  const anchor = entry.inReplyTo;
  check(anchor === null || exact(anchor, ANCHOR) && id(anchor.stream) && id(anchor.operationId) && digest(anchor.fingerprint));
  const object = entry.object;
  const canonical = Object.fromEntries(ENTRY.map(key => [key, entry[key]]));
  if (entry.kind === 'put') {
    check(exact(object, ['sha256', 'byteCount']) && digest(object.sha256) &&
      positive(object.byteCount) && object.byteCount <= MAX_FILE_BYTES);
    canonical.object = { sha256: object.sha256, byteCount: object.byteCount };
  } else {
    check(entry.kind === 'tombstone' && entry.revision > 1 && object === null && anchor === null);
  }
  if (anchor !== null) canonical.inReplyTo = Object.fromEntries(ANCHOR.map(key => [key, anchor[key]]));
  check(encoder.encode(JSON.stringify(canonical)).byteLength <= MAX_ENTRY_BYTES);
}

export async function validateExperienceMailboxPair(pair, scope) {
  return checkPair(pair, structuredClone(scope));
}

async function checkPair(pair, scope) {
  const { entry, receipt } = structuredClone(pair) ?? {};
  checkEntry(entry, scope);
  check(exact(receipt, ['kind', ...RECEIPT]) && receipt.kind === 'storage-receipt' &&
    equal(receipt, entry, ['operationId', 'position']) && digest(receipt.fingerprint));
  const object = entry.object === null ? null : [entry.object.sha256, entry.object.byteCount];
  const anchor = entry.inReplyTo === null ? null : ANCHOR.map(key => entry.inReplyTo[key]);
  const tuple = [entry.format, ...SCOPE.map(key => entry[key]), entry.operationId,
    entry.position, entry.kind, entry.reportId, entry.revision, entry.previous, object, anchor];
  check(await hash(encoder.encode(JSON.stringify(tuple))) === receipt.fingerprint, 'receipt-integrity');
  return { entry, receipt };
}

function checkCheckpoint(value, scope) {
  check(exact(value, ['scope', 'position']) && exact(value.scope, SCOPE) &&
    equal(value.scope, scope, SCOPE) && integer(value.position) && value.position <= MAX_OPERATIONS,
  'invalid-checkpoint');
}

function checkOutcome(value, receipt, allowUnconfirmed = false) {
  check(equal(value, receipt, RECEIPT));
  if (allowUnconfirmed && value?.kind === 'receiver-outcome-unconfirmed') {
    check(exact(value, ['kind', ...RECEIPT]));
  } else {
    check(exact(value, ['ok', 'kind', ...RECEIPT, 'decision']) && value.ok === true &&
      value.kind === 'receiver-decision' && DECISIONS.includes(value.decision));
  }
  return value;
}

export function createExperienceMailboxClient({
  origin, scope, bearer, fetchImpl = globalThis.fetch?.bind(globalThis), timeoutMs = 10_000,
} = {}) {
  // This adapter handles operator credentials and belongs in the native app.
  // A browser-facing host must expose scoped results without the bearer.
  if (typeof globalThis.process?.versions?.node !== 'string') fail('native-only');
  const base = new URL(origin);
  check(base.origin === origin && (base.protocol === 'https:' ||
    base.protocol === 'http:' && base.hostname === '127.0.0.1') &&
    scope && ['stream', 'publisher', 'recipient', 'sourceSystem'].every(key => id(scope[key])) &&
    integer(scope.epoch) && scope.publisher !== scope.recipient &&
    typeof bearer === 'string' && TOKEN.test(bearer) && typeof fetchImpl === 'function' &&
    positive(timeoutMs) && timeoutMs <= 60_000, 'invalid-configuration');
  scope = Object.fromEntries([...SCOPE, 'sourceSystem'].map(key => [key, scope[key]]));
  const prefix = origin + '/experience-exchange/v1/streams/' + encodeURIComponent(scope.stream) + '/';
  const proofs = new WeakMap();

  async function request(action, body, signal, decode) {
    const deadline = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let response;
    try {
      response = await fetchImpl(prefix + action, {
        method: 'POST', redirect: 'error', cache: 'no-store', credentials: 'omit', signal: combined,
        headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch {
      fail(combined.aborted ? 'request-aborted' : 'unavailable');
    }
    if (response.status !== 200) {
      let outcome;
      try { outcome = await readJson(response, 1024); } catch {}
      const typed = exact(outcome, ['code']) && typeof outcome.code === 'string' &&
        /^[a-z][a-z0-9_-]{0,79}$/.test(outcome.code);
      fail(typed ? outcome.code : 'request-refused', response.status);
    }
    try { return await decode(response); }
    catch (error) {
      if (combined.aborted) fail('request-aborted');
      if (error?.code) throw error;
      fail('invalid-response');
    }
  }

  async function json(action, body, signal) {
    return request(action, body, signal, readJson);
  }

  async function open({ checkpoint, signal } = {}) {
    const cursor = checkpoint === undefined ? undefined : structuredClone(checkpoint);
    if (cursor !== undefined) checkCheckpoint(cursor, scope);
    const result = await json('open', cursor === undefined ? {} : { checkpoint: cursor }, signal);
    check(exact(result, ['checkpoint', 'entries']) && Array.isArray(result.entries) && result.entries.length <= 16);
    checkCheckpoint(result.checkpoint, scope);
    if (cursor !== undefined) check(result.checkpoint.position === cursor.position, 'invalid-checkpoint');
    const ids = new Set();
    for (const [index, pair] of result.entries.entries()) {
      check(exact(pair, ['entry', 'receipt']));
      const { receipt } = await checkPair(pair, scope);
      check(receipt.position === result.checkpoint.position + index + 1 && !ids.has(receipt.operationId));
      ids.add(receipt.operationId);
    }
    return result;
  }

  async function read(pair, { previous, signal } = {}) {
    const { entry, receipt } = await checkPair(pair, scope);
    check(entry.kind === 'put', 'artifact-withdrawn');
    const bytes = await request('read', { receipt }, signal, response => {
      check(/^application\/octet-stream(?:\s*;|$)/i.test(response.headers.get('content-type') ?? ''));
      return boundedBytes(response, entry.object.byteCount);
    });
    check(bytes.length === entry.object.byteCount && await hash(bytes) === entry.object.sha256, 'artifact-integrity');
    const checked = await readSelectedReport(bytes, { recipient: scope.recipient, previous });
    check(checked.ok, checked.code ?? 'artifact-refused');
    const { report } = checked;
    check(report.id === entry.reportId && report.revision === entry.revision && report.previous === entry.previous &&
      report.source.system === scope.sourceSystem && report.audience.length === 1 && report.audience[0] === scope.recipient,
    'artifact-scope-refused');
    const verified = Object.freeze({});
    proofs.set(verified, receipt.fingerprint);
    return { bytes, report, verified };
  }

  async function admit(pair, { decision, verified, signal } = {}) {
    const { entry, receipt } = await checkPair(pair, scope);
    check(DECISIONS.includes(decision), 'invalid-decision');
    const body = { receipt, decision };
    if (decision === 'accepted') {
      check(entry.kind === 'put' && proofs.get(verified) === receipt.fingerprint, 'artifact-unverified');
      body.bytesVerified = entry.object.sha256;
    }
    const result = checkOutcome(await json('admit', body, signal), receipt);
    check(result.decision === decision, 'receiver-outcome-conflict');
    return result;
  }

  async function reconcile(pair, { signal } = {}) {
    const { receipt } = await checkPair(pair, scope);
    return checkOutcome(await json('reconcile', { receipt }, signal), receipt, true);
  }

  async function checkpoint(pair, { signal } = {}) {
    const { receipt } = await checkPair(pair, scope);
    const result = await json('checkpoint', { receipt }, signal);
    checkCheckpoint(result, scope);
    check(result.position >= receipt.position, 'invalid-checkpoint');
    return result;
  }

  async function resnapshot({ signal } = {}) {
    const result = await json('resnapshot', {}, signal);
    check(exact(result, ['kind', 'scope', 'version', 'position', 'checkpoint', 'observedAt', 'entries']) &&
      result.kind === 'scoped-snapshot' && exact(result.scope, SCOPE) && equal(result.scope, scope, SCOPE) &&
      positive(result.version) && integer(result.position) && result.position <= MAX_OPERATIONS &&
      integer(result.checkpoint) && result.checkpoint <= result.position && integer(result.observedAt) &&
      Array.isArray(result.entries) && result.entries.length === result.position);
    const ids = new Set(), reports = new Map();
    for (const [index, item] of result.entries.entries()) {
      check(exact(item, ['entry', 'receipt', 'available', 'outcome']) && typeof item.available === 'boolean');
      const { entry, receipt } = await checkPair(item, scope);
      const previous = reports.get(entry.reportId);
      check(receipt.position === index + 1 && !ids.has(receipt.operationId) &&
        entry.revision === (previous?.revision ?? 0) + 1 && previous?.kind !== 'tombstone');
      if (item.outcome !== null) checkOutcome(item.outcome, receipt);
      else check(receipt.position > result.checkpoint);
      ids.add(receipt.operationId);
      reports.set(entry.reportId, entry);
    }
    for (const { entry, available } of result.entries) {
      const current = reports.get(entry.reportId);
      check(available === (current.revision === entry.revision && current.kind === 'put'));
    }
    return result;
  }

  return Object.freeze({ open, read, admit, reconcile, checkpoint, resnapshot });
}
