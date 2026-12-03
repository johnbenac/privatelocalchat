// Local selected-mailbox effects belong to the receiving conversation.
// The encounter writer persists their receipt and projection in one operation.
import { encounterId, isId, tupleDigest } from './records.mjs';
import { MAX_FILE_BYTES, readSelectedReport } from './selected-report-wire.mjs';
import { validateExperienceMailboxPair } from './experience-mailbox-client.mjs';

const SLOT = 'privateExperienceExchange';
const SCOPE_KEYS = ['stream', 'publisher', 'recipient', 'epoch'];
const RECEIPT_KEYS = ['kind', 'operationId', 'position', 'fingerprint'];
const DECISIONS = ['accepted', 'refused', 'withdrawn'];
const MAX_OPERATIONS = 128;
const MAX_CONVERSATION_BYTES = 2 * 1024 * 1024;
const encoder = new TextEncoder();
const wireId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9:._/+@~-]{0,299}$/u.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => integer(value) && value > 0;
const digest = value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/u.test(value);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => object(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));
const matches = (actual, expected, keys) => keys.every(key => actual?.[key] === expected?.[key]);
const refuse = (code, message) => ({ refuse: code, message });
const denied = () => ({ ok: false, code: 'exchange-authority', message: 'The selected mailbox is not approved for this recipient.' });
const conflict = () => refuse('exchange-operation-conflict', 'The stored mailbox operation differs from this receipt.');

function scopeShape(scope) {
  return exact(scope, SCOPE_KEYS) && [scope.stream, scope.publisher, scope.recipient].every(wireId)
    && scope.publisher !== scope.recipient && integer(scope.epoch);
}

function receiptShape(receipt) {
  return exact(receipt, RECEIPT_KEYS) && receipt.kind === 'storage-receipt' && wireId(receipt.operationId)
    && positive(receipt.position) && receipt.position <= MAX_OPERATIONS && digest(receipt.fingerprint);
}

async function accessReport(bytes, entry, sourceSystem) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== entry.object?.byteCount) return null;
  const hash = 'sha256:' + Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes)),
    byte => byte.toString(16).padStart(2, '0')).join('');
  if (hash !== entry.object.sha256) return null;
  const result = await readSelectedReport(bytes, { recipient: entry.recipient });
  if (!result.ok) return null;
  const { report } = result;
  if (report.id !== entry.reportId || report.revision !== entry.revision ||
    report.previous !== entry.previous || report.source.system !== sourceSystem ||
    report.audience.length !== 1 || report.audience[0] !== entry.recipient) return null;
  return report;
}

export function createExperienceExchangeStore({ mutateLedger, snapshot, thread, receiver, scope, sourceSystem, guard } = {}) {
  if (typeof mutateLedger !== 'function' || typeof snapshot !== 'function' || typeof guard !== 'function' ||
      !isId(thread) || !isId(receiver) || !scopeShape(scope) || !wireId(sourceSystem)) {
    throw new TypeError('A mailbox needs a saved conversation, exact scope and current local approval.');
  }
  const approved = Object.freeze({ ...scope });
  const id = encounterId(thread);
  const scopeKey = tupleDigest('plc-mailbox-scope-v1', ...SCOPE_KEYS.map(k => approved[k]));
  const key = tupleDigest('plc-mailbox-v1', thread, receiver, ...SCOPE_KEYS.map(k => approved[k]), sourceSystem);
  const empty = () => ({ v: 1, scopeKey, version: 0, position: 0, operations: [], latest: [] });

  function bindingAvailable(ledger) {
    return Object.entries(ledger.encounters).every(([owner, encounter]) =>
      Object.entries(encounter[SLOT] ?? {}).every(([slot, value]) =>
        value?.scopeKey !== scopeKey || (owner === id && slot === key)));
  }

  function isAuthorized(ledger) {
    try {
      return ledger.encounters[id]?.thread === thread && ledger.participants[receiver]?.encounter === id && guard(ledger) === true;
    } catch { return false; }
  }

  function stateOf(ledger) {
    const slots = ledger.encounters[id][SLOT];
    if (slots !== undefined && !object(slots)) return null;
    const value = slots && Object.hasOwn(slots, key) ? slots[key] : empty();
    if (value?.v !== 1 || !integer(value.version) || !integer(value.position) ||
        !Array.isArray(value.operations) || !Array.isArray(value.latest) ||
        value.operations.length > MAX_OPERATIONS || value.latest.length > MAX_OPERATIONS ||
        value.operations.length !== value.position + (value.pending ? 1 : 0)) return null;
    return value;
  }

  function descriptor(item) {
    return item?.integrity ? { id: item.id, revision: item.revision, digest: item.integrity,
      source: { system: sourceSystem, encounter: item.sourceEncounter } } : null;
  }

  function view(value) {
    const reports = value.latest.filter(item => item.report && item.position <= value.position)
      .map(({ report, position }) => ({ report, position, receiver, receipt: value.operations[position - 1].receipt }));
    const operation = value.pending ? value.operations.at(-1) : null;
    const pending = operation ? {
      ...operation, report: value.latest.find(item => item.position === operation.receipt.position)?.report ?? null,
    } : null;
    const frontiers = value.latest.filter(item => item.position <= value.position).map(descriptor).filter(Boolean);
    return structuredClone({
      version: value.version, checkpoint: { scope: approved, position: value.position },
      pending, reports, frontiers,
    });
  }

  function run(change) {
    return mutateLedger(ledger => {
      if (!isAuthorized(ledger)) return refuse('exchange-authority', 'The mailbox approval changed.');
      if (!bindingAvailable(ledger)) return refuse('exchange-bound-elsewhere', 'This mailbox is already attached to another conversation or recipient.');
      const current = stateOf(ledger);
      if (!current) return refuse('exchange-unreadable', 'The mailbox records were kept for review.');
      const next = structuredClone(current);
      const outcome = change(next);
      if (outcome?.refuse) return outcome;
      if (outcome?.changed) {
        if (!positive(next.version + 1)) return refuse('exchange-exhausted', 'The mailbox can no longer advance.');
        next.version++;
        const encounter = ledger.encounters[id];
        const slots = { ...encounter[SLOT], [key]: next };
        if (encoder.encode(JSON.stringify(slots)).byteLength > MAX_CONVERSATION_BYTES) {
          return refuse('exchange-storage-limit', 'The selected mailbox exceeds this conversation’s storage limit.');
        }
        encounter[SLOT] = slots;
      }
      return { result: view(next) };
    }, { thread, guard: isAuthorized });
  }

  async function settle({ entry, receipt, decision, bytes } = {}) {
    if (bytes instanceof Uint8Array && bytes.byteLength > MAX_FILE_BYTES) {
      return { ok: false, code: 'exchange-unverified-artifact' };
    }
    const input = bytes instanceof Uint8Array ? bytes.slice() : bytes;
    try { ({ entry, receipt } = await validateExperienceMailboxPair({ entry, receipt }, approved)); }
    catch { return { ok: false, code: 'exchange-invalid-operation' }; }
    if (!DECISIONS.includes(decision) || (entry.kind === 'tombstone' && decision !== 'withdrawn') ||
        (decision !== 'accepted' && bytes != null)) return { ok: false, code: 'exchange-invalid-operation' };
    const report = decision === 'accepted' ? await accessReport(input, entry, sourceSystem) : null;
    if (decision === 'accepted' && !report) return { ok: false, code: 'exchange-unverified-artifact' };

    return run(next => {
      const prior = next.operations.find(operation => operation.receipt.operationId === receipt.operationId);
      if (prior) {
        return matches(prior.receipt, receipt, RECEIPT_KEYS) && prior.decision === decision ? null : conflict();
      }
      if (next.pending || receipt.position !== next.position + 1) {
        return refuse('exchange-order', 'Settle the preceding mailbox operation before advancing.');
      }
      const old = next.latest.find(item => item.id === entry.reportId);
      if (entry.revision !== (old?.revision ?? 0) + 1 ||
          (old?.integrity && old.integrity !== entry.previous) ||
          (report && old?.sourceEncounter && old.sourceEncounter !== report.source.encounter)) {
        return refuse('exchange-revision-conflict', 'The selected report does not continue the held revision.');
      }
      const latest = { id: entry.reportId, revision: entry.revision, position: receipt.position,
        sourceEncounter: report?.source.encounter ?? old?.sourceEncounter ?? null,
        integrity: report?.integrity.digest ?? null, report };
      next.latest = [...next.latest.filter(item => item.id !== latest.id), latest];
      next.operations.push({ entry, receipt, decision, previous: descriptor(old) });
      next.pending = true;
      return { changed: true };
    });
  }

  // Use only after a current service reconciliation says the pending local
  // effect is unconfirmed and its old artifact is now withdrawn.
  function withdrawPending(receipt) {
    if (!receiptShape(receipt)) return Promise.resolve({ ok: false, code: 'exchange-invalid-receipt' });
    const expected = structuredClone(receipt);
    return run(next => {
      const operation = next.pending && next.operations.at(-1);
      if (!matches(operation?.receipt, expected, RECEIPT_KEYS)) return conflict();
      if (operation.decision === 'withdrawn') return null;
      operation.decision = 'withdrawn';
      next.latest.find(item => item.position === expected.position).report = null;
      return { changed: true };
    });
  }

  function confirm({ receipt, outcome, checkpoint } = {}) {
    if (!receiptShape(receipt) || !exact(outcome, ['ok', 'kind', 'operationId', 'position', 'fingerprint', 'decision']) ||
        outcome.ok !== true || outcome.kind !== 'receiver-decision' || !DECISIONS.includes(outcome.decision) ||
        !matches(outcome, receipt, ['operationId', 'position', 'fingerprint']) ||
        !exact(checkpoint, ['scope', 'position']) || !scopeShape(checkpoint.scope) ||
        !matches(checkpoint.scope, approved, SCOPE_KEYS) || checkpoint.position !== receipt.position) {
      return Promise.resolve({ ok: false, code: 'exchange-unconfirmed' });
    }
    const expected = structuredClone(receipt);
    const decision = outcome.decision;
    return run(next => {
      const operation = next.operations[expected.position - 1];
      if (!matches(operation?.receipt, expected, RECEIPT_KEYS) || operation.decision !== decision) return conflict();
      if (expected.position <= next.position) return null;
      if (!next.pending || expected.position !== next.position + 1) return conflict();
      next.position = expected.position;
      delete next.pending;
      return { changed: true };
    });
  }

  function visible() {
    const initial = snapshot();
    if (!initial?.ok || !isAuthorized(initial.ledger) || !bindingAvailable(initial.ledger)) return denied();
    const value = stateOf(initial.ledger);
    if (!value) return { ok: false, code: 'exchange-unreadable' };
    const epoch = initial.ledger.epoch;
    return { ok: true, result: view(value), current(ledger) {
      if (!ledger) {
        const fresh = snapshot();
        if (!fresh?.ok) return false;
        ledger = fresh.ledger;
      }
      return ledger.epoch === epoch && isAuthorized(ledger) && bindingAvailable(ledger) && stateOf(ledger)?.version === value.version;
    } };
  }

  return Object.freeze({
    bind: () => run(next => {
      if (next.version > 0 && next.scopeKey === scopeKey) return null;
      next.scopeKey = scopeKey;
      return { changed: true };
    }),
    read: () => run(() => null), settle, withdrawPending, confirm, visible,
  });
}
