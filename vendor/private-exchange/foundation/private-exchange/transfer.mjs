// Bounded private file and direct transfer. Application decisions and writers
// live outside this carrier. A pair key protects bytes, not personhood.
import {createCipheriv, createDecipheriv, createHash, randomBytes} from 'node:crypto';
import {readSelectedReport, MAX_FILE_BYTES} from '../../contracts/selected-report/1/reference.mjs';
import {MAX_ENTRY_BYTES, observeExchange, readExchangeEntry} from '../../contracts/experience-exchange/1/reference.mjs';

const FORMAT = 'cosmoshot/private-resource-exchange/1';
export const MEDIA_TYPE = 'application/vnd.cosmoshot.private-resource-exchange+json';
export const MAX_PACKET_BYTES = 3 * 1024 * 1024;
const MAX_PLAINTEXT_BYTES = 2 * 1024 * 1024;
const MAX_OBJECT_BYTES = 1024 * 1024;
const MAX_ITEMS = 16;
const kinds = new Set(['workflow', 'character', 'selected-report', 'memory', 'history', 'weights']);
const idPattern = /^[A-Za-z0-9][A-Za-z0-9:._/+@~-]{0,299}$/u;
const digestPattern = /^sha256:[a-f0-9]{64}$/u;
const base64Pattern = /^[A-Za-z0-9_-]*$/u;
const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const exact = (value, fields) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === fields.length && fields.every(name => Object.hasOwn(value, name));
const id = value => typeof value === 'string' && idPattern.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const digest = value => typeof value === 'string' && digestPattern.test(value);
const refuse = code => ({ok: false, code});

export function objectIdentity(bytes) {
  return {sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex'), byteCount: bytes.byteLength};
}

function permit(grant, action, now) {
  return grant && id(grant.sender) && id(grant.recipient) && grant.sender !== grant.recipient &&
    integer(grant.epoch) && integer(grant.expiresAt) && integer(now) && now < grant.expiresAt &&
    grant.active === true && Array.isArray(grant.actions) && grant.actions.includes(action) &&
    Array.isArray(grant.resources) && grant.resources.length <= MAX_ITEMS &&
    grant.resources.every(resource => exact(resource, ['id', 'kind', 'version', 'sourceSystem']) &&
      id(resource.id) && kinds.has(resource.kind) && id(resource.version) && id(resource.sourceSystem));
}

function associatedData(grant) {
  return Buffer.from(JSON.stringify([FORMAT, grant.sender, grant.recipient, grant.epoch]));
}

function validDescriptor(object, included) {
  return exact(object, ['sha256', 'byteCount']) && digest(object.sha256) &&
    Number.isSafeInteger(object.byteCount) && object.byteCount > 0 &&
    (!included || object.byteCount <= MAX_OBJECT_BYTES);
}

function base64(value, maxLength) {
  if (typeof value !== 'string' || value.length > Math.ceil(maxLength * 4 / 3) ||
      !base64Pattern.test(value)) throw new TypeError('invalid encoded bytes');
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length > maxLength || bytes.toString('base64url') !== value) {
    throw new TypeError('invalid encoded bytes');
  }
  return bytes;
}

function safeReference(value) {
  if (typeof value !== 'string' || value.length > 2048) return false;
  const url = URL.parse(value);
  return url?.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search &&
    url.href === value;
}

function orderedUnique(items, pick) {
  return items.every((item, index) => index === 0 || pick(items[index - 1]) < pick(item));
}

function allowedResource(grant, item) {
  return grant.resources.some(resource => resource.id === item.id && resource.kind === item.kind &&
    resource.version === item.version && resource.sourceSystem === item.source.system);
}

export function transferStillAuthorized(opened, grant, now) {
  return opened?.ok && permit(grant, 'receive', now) && opened.sender === grant.sender &&
    opened.recipient === grant.recipient && opened.epoch === grant.epoch &&
    opened.entries.every(item => allowedResource(grant, item));
}

function checkedPayload(payload, grant) {
  if (!exact(payload, ['operationId', 'sender', 'recipient', 'epoch', 'entries', 'reportEntry']) ||
      !id(payload.operationId) || payload.sender !== grant.sender || payload.recipient !== grant.recipient ||
      payload.epoch !== grant.epoch || !Array.isArray(payload.entries) ||
      !payload.entries.length || payload.entries.length > MAX_ITEMS) return refuse('scope-or-manifest-refused');
  const verified = [];
  let includedBytes = 0;
  for (const item of payload.entries) {
    if (!exact(item, ['id', 'kind', 'version', 'source', 'change', 'object', 'bytes', 'reference']) ||
        !id(item.id) || !kinds.has(item.kind) || !id(item.version) ||
        !exact(item.source, ['system', 'record', 'revision']) || !id(item.source.system) ||
        !id(item.source.record) || !integer(item.source.revision) || !item.source.revision ||
        !exact(item.change, ['kind', 'previous']) ||
        (item.source.revision === 1
          ? item.change.kind !== 'put' || item.change.previous !== null
          : !['correct', 'tombstone'].includes(item.change.kind) || !digest(item.change.previous))) {
      return refuse('scope-or-manifest-refused');
    }
    if (!allowedResource(grant, item)) return refuse('resource-refused');
    const descriptor = item.object;
    let bytes = null;
    if (item.change.kind === 'tombstone') {
      if (descriptor !== null || item.bytes !== null || item.reference !== null) return refuse('invalid-object');
    } else if (item.bytes !== null) {
      if (item.reference !== null || !validDescriptor(descriptor, true)) return refuse('invalid-object');
      bytes = base64(item.bytes, MAX_OBJECT_BYTES);
      const actual = objectIdentity(bytes);
      if (actual.sha256 !== descriptor.sha256 || actual.byteCount !== descriptor.byteCount) {
        return refuse('artifact-integrity');
      }
      includedBytes += bytes.length;
      if (includedBytes > MAX_OBJECT_BYTES) return refuse('payload-too-large');
    } else if (!validDescriptor(descriptor, false) || !safeReference(item.reference)) {
      return refuse('invalid-reference');
    }
    verified.push({...item, bytes});
  }
  if (!orderedUnique(verified, item => item.id)) return refuse('scope-or-manifest-refused');
  const reportEntry = payload.reportEntry === null ? null : base64(payload.reportEntry, MAX_ENTRY_BYTES);
  if (reportEntry !== null && (verified.length !== 1 || verified[0].kind !== 'selected-report')) {
    return refuse('invalid-report-transfer');
  }
  return {ok: true, kind: 'verified-transfer', operationId: payload.operationId,
    sender: payload.sender, recipient: payload.recipient, epoch: payload.epoch, entries: verified, reportEntry};
}

function encode(value) {
  return Buffer.from(JSON.stringify(value), 'utf8');
}

// The 12-byte randomly generated nonce is independent for every new packet.
// Exact retransmission can reuse the original sealed packet without resealing.
export function sealTransfer({operationId, entries, reportEntry = null}, {grant, key, now}) {
  if (!permit(grant, 'send', now) || !(key instanceof Uint8Array) || key.length !== 32) {
    return refuse('scope-refused');
  }
  if (!Array.isArray(entries) || entries.length > MAX_ITEMS || entries.some(item =>
    !item || item.bytes !== null && (!(item.bytes instanceof Uint8Array) || item.bytes.length > MAX_OBJECT_BYTES))) {
    return refuse('invalid-object');
  }
  if (entries.reduce((size, item) => size + (item.bytes?.byteLength ?? 0), 0) > MAX_OBJECT_BYTES) {
    return refuse('payload-too-large');
  }
  if (reportEntry !== null && (!(reportEntry instanceof Uint8Array) ||
      reportEntry.length > MAX_ENTRY_BYTES)) return refuse('invalid-report-transfer');
  const payload = {
    operationId, sender: grant.sender, recipient: grant.recipient, epoch: grant.epoch,
    reportEntry: reportEntry === null ? null : Buffer.from(reportEntry).toString('base64url'),
    entries: entries.map(item => ({...item, bytes: item.bytes === null ? null : Buffer.from(item.bytes).toString('base64url')})),
  };
  const verified = checkedPayload(payload, grant);
  if (!verified.ok) return verified;
  const plaintext = encode(payload);
  if (plaintext.length > MAX_PLAINTEXT_BYTES) return refuse('payload-too-large');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(associatedData(grant));
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const packet = encode([FORMAT, iv.toString('base64url'), encrypted.toString('base64url'),
    cipher.getAuthTag().toString('base64url')]);
  return {ok: true, kind: 'sealed-transfer', packet};
}

export async function openTransfer(packet, {grant, key, now}) {
  if (!permit(grant, 'receive', now) || !(key instanceof Uint8Array) || key.length !== 32) {
    return refuse('scope-refused');
  }
  if (!(packet instanceof Uint8Array) || packet.byteLength > MAX_PACKET_BYTES) return refuse('invalid-packet');
  try {
    const envelope = JSON.parse(decoder.decode(packet));
    if (!Array.isArray(envelope) || envelope.length !== 4 || envelope[0] !== FORMAT) {
      return refuse('invalid-packet');
    }
    const iv = base64(envelope[1], 12);
    const tag = base64(envelope[3], 16);
    if (iv.length !== 12 || tag.length !== 16) return refuse('invalid-packet');
    const ciphertext = base64(envelope[2], MAX_PLAINTEXT_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(associatedData(grant));
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const payload = JSON.parse(decoder.decode(plaintext));
    // Exact internal encoding precludes ambiguous duplicate members.
    if (!encode(payload).equals(plaintext)) return refuse('invalid-packet');
    const opened = checkedPayload(payload, grant);
    if (!opened.ok) return opened;
    for (const item of opened.entries) {
      if (item.kind !== 'selected-report' || item.change.kind === 'tombstone') continue;
      if (!item.bytes || item.version !== '1' || item.bytes.byteLength > MAX_FILE_BYTES) {
        return refuse('report-refused');
      }
      const checked = await readSelectedReport(item.bytes, {recipient: opened.recipient});
      if (!checked.ok || checked.report.audience.length !== 1 || checked.report.source.system !== item.source.system ||
          checked.report.id !== item.source.record || checked.report.revision !== item.source.revision ||
          checked.report.previous !== item.change.previous) return refuse('report-refused');
    }
    return opened;
  } catch {
    return refuse('invalid-packet');
  }
}

// The selected-report path has a separate, exact profile. Do not reinterpret
// general transfer metadata as authorizing a T420 report or checkpoint.
export async function prepareReportTransfer(opened, state, context) {
  if (!opened?.ok || opened.kind !== 'verified-transfer' || opened.entries.length !== 1 ||
      !(opened.reportEntry instanceof Uint8Array)) return refuse('invalid-report-transfer');
  const parsed = readExchangeEntry(opened.reportEntry);
  if (!parsed.ok) return parsed;
  const {entry} = parsed;
  const [item] = opened.entries;
  if (opened.operationId !== entry.operationId || opened.sender !== entry.publisher ||
      opened.recipient !== entry.recipient || opened.epoch !== entry.epoch ||
      item.kind !== 'selected-report' || item.version !== '1' || item.id !== entry.reportId ||
      item.source.record !== entry.reportId || item.source.revision !== entry.revision ||
      item.change.previous !== entry.previous ||
      item.change.kind !== (entry.kind === 'tombstone' ? 'tombstone' : entry.revision === 1 ? 'put' : 'correct') ||
      item.source.system !== context.grant?.sourceSystem ||
      entry.kind === 'put' && (!(item.bytes instanceof Uint8Array) ||
        item.object?.sha256 !== entry.object.sha256 || item.object.byteCount !== entry.object.byteCount)) {
    return refuse('invalid-report-transfer');
  }
  return observeExchange(state, entry, {...context, bytes: item.bytes});
}
