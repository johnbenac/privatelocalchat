// Reports that arrived as a sealed file or at the person's private endpoint
// belong to the receiving conversation, like mailbox reports (T820). There is
// no service to attest a decision, so one local write is the whole decision:
// it stores the operation and the current report together, idempotent by
// operation id. Nothing here reaches the shared transcript.
import { encounterId, isId, tupleDigest } from './records.mjs';
import { MAX_FILE_BYTES, readSelectedReport } from './selected-report-wire.mjs';

const SLOT = 'privateTransferExchange';
const DECISIONS = ['accepted', 'refused', 'withdrawn'];
const MAX_OPERATIONS = 128;
const MAX_CONVERSATION_BYTES = 2 * 1024 * 1024;
const encoder = new TextEncoder();
const wireId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9:._/+@~-]{0,299}$/u.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const digest = value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/u.test(value);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const refuse = (code, message) => ({ refuse: code, message });

async function sha256(bytes) {
  return 'sha256:' + Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes)),
    byte => byte.toString(16).padStart(2, '0')).join('');
}

// scope: { sender, recipient, epoch } as the operator's grant names them.
export function createPrivateTransferStore({ mutateLedger, snapshot, thread, receiver, scope, sourceSystem, guard } = {}) {
  if (typeof mutateLedger !== 'function' || typeof snapshot !== 'function' || typeof guard !== 'function' ||
      !isId(thread) || !isId(receiver) || !object(scope) || !wireId(scope.sender) || !wireId(scope.recipient) ||
      !integer(scope.epoch) || scope.sender === scope.recipient || !wireId(sourceSystem)) {
    throw new TypeError('A private transfer needs a saved conversation, an exact scope and current local approval.');
  }
  const approved = Object.freeze({ sender: scope.sender, recipient: scope.recipient, epoch: scope.epoch });
  const id = encounterId(thread);
  const scopeKey = tupleDigest('plc-transfer-scope-v1', approved.sender, approved.recipient, approved.epoch);
  const key = tupleDigest('plc-transfer-v1', thread, receiver, approved.sender, approved.recipient, approved.epoch, sourceSystem);
  const empty = () => ({ v: 1, scopeKey, version: 0, operations: [], latest: [] });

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
    if (value?.v !== 1 || !integer(value.version) || !Array.isArray(value.operations) || !Array.isArray(value.latest) ||
        value.operations.length > MAX_OPERATIONS || value.latest.length > MAX_OPERATIONS) return null;
    return value;
  }

  const view = value => structuredClone({
    version: value.version, scope: approved,
    reports: value.latest.filter(item => item.report).map(({ report, operationId }) => ({ report, receipt: { operationId } })),
    frontiers: value.latest.filter(item => item.integrity).map(item => ({ id: item.id, revision: item.revision,
      digest: item.integrity, source: { system: sourceSystem, encounter: item.sourceEncounter } })),
    operations: value.operations.map(({ operationId, reportId, revision, decision }) => ({ operationId, reportId, revision, decision })),
  });

  function run(change) {
    return mutateLedger(ledger => {
      if (!isAuthorized(ledger)) return refuse('exchange-authority', 'The private transfer approval changed.');
      if (!bindingAvailable(ledger)) return refuse('exchange-bound-elsewhere', 'This sender is already attached to another conversation or recipient.');
      const current = stateOf(ledger);
      if (!current) return refuse('exchange-unreadable', 'The transfer records were kept for review.');
      const next = structuredClone(current);
      const outcome = change(next);
      if (outcome?.refuse) return outcome;
      if (outcome?.changed) {
        next.version++;
        const encounter = ledger.encounters[id];
        const slots = { ...encounter[SLOT], [key]: next };
        if (encoder.encode(JSON.stringify(slots)).byteLength > MAX_CONVERSATION_BYTES) {
          return refuse('exchange-storage-limit', 'Private transfers exceed this conversation’s storage limit.');
        }
        encounter[SLOT] = slots;
      }
      return { result: view(next) };
    }, { thread, guard: isAuthorized });
  }

  // item: { id, revision, change: 'put'|'correct'|'tombstone', previous, object: { sha256, byteCount } | null }
  async function settle({ operationId, item, decision, bytes } = {}) {
    if (!wireId(operationId) || !object(item) || !wireId(item.id) || !integer(item.revision) || item.revision < 1 ||
        !['put', 'correct', 'tombstone'].includes(item.change) || !DECISIONS.includes(decision) ||
        (item.previous !== null && !digest(item.previous)) ||
        (item.change === 'tombstone') !== (decision === 'withdrawn') ||
        (decision !== 'accepted' && bytes != null)) return { ok: false, code: 'exchange-invalid-operation' };
    let report = null;
    if (decision === 'accepted') {
      if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_FILE_BYTES || !object(item.object) ||
          bytes.byteLength !== item.object.byteCount || await sha256(bytes) !== item.object.sha256) {
        return { ok: false, code: 'exchange-unverified-artifact' };
      }
      const read = await readSelectedReport(bytes.slice(), { recipient: approved.recipient });
      report = read.ok ? read.report : null;
      if (!report || report.id !== item.id || report.revision !== item.revision || report.previous !== item.previous ||
          report.source.system !== sourceSystem || report.audience.length !== 1 || report.audience[0] !== approved.recipient) {
        return { ok: false, code: 'exchange-unverified-artifact' };
      }
    }
    return run(next => {
      const prior = next.operations.find(op => op.operationId === operationId && op.reportId === item.id);
      if (prior) {
        return prior.decision === decision && prior.revision === item.revision ? null
          : refuse('exchange-operation-conflict', 'The stored transfer operation differs from this one.');
      }
      if (next.operations.some(op => op.operationId === operationId)) {
        return refuse('exchange-operation-conflict', 'The stored transfer operation differs from this one.');
      }
      const old = next.latest.find(entry => entry.id === item.id);
      if (item.revision !== (old?.revision ?? 0) + 1 || (old?.integrity && old.integrity !== item.previous) ||
          (report && old?.sourceEncounter && old.sourceEncounter !== report.source.encounter)) {
        return refuse('exchange-revision-conflict', 'The selected report does not continue the held revision.');
      }
      const latest = { id: item.id, revision: item.revision, operationId,
        sourceEncounter: report?.source.encounter ?? old?.sourceEncounter ?? null,
        integrity: report?.integrity.digest ?? null, report };
      next.latest = [...next.latest.filter(entry => entry.id !== latest.id), latest];
      next.operations.push({ operationId, reportId: item.id, revision: item.revision, decision });
      return { changed: true };
    });
  }

  function visible() {
    const initial = snapshot();
    if (!initial?.ok || !isAuthorized(initial.ledger) || !bindingAvailable(initial.ledger)) {
      return { ok: false, code: 'exchange-authority', message: 'The private transfer is not approved for this recipient.' };
    }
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

  return Object.freeze({ bind: () => run(next => { if (next.version > 0) return null; next.scopeKey = scopeKey; return { changed: true }; }),
    read: () => run(() => null), settle, visible });
}
