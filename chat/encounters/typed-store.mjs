// The encounter writer projects its existing ledger into vault entities, one per
// owning chat or standalone encounter. No ledger payload is stored under the DEK.
import { emptyLedger, newUuid, parseLedger } from './records.mjs';

const refused = (code, message, extra) => ({ ok: false, code, message, ...extra });
const sourceChanged = () => refused('legacy-source-changed', 'The unencrypted conversation records changed during conversion. They were kept for review.');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const logicalOf = ({v, rev, epoch}) => ({v, rev, epoch});

function materialize({ encounters, index }) {
  const ledger = { ...emptyLedger(), ...index.logical };
  for (const { id, value } of encounters) {
    copyOwnRecords(ledger.encounters, [[id, value.encounter]]);
    for (const key of ['participants', 'events', 'holders']) copyOwnRecords(ledger[key], Object.entries(value[key]));
  }
  return ledger;
}

function copyOwnRecords(target, entries) {
  for (const [key, value] of entries) {
    if (Object.hasOwn(target, key)) throw new Error('Encrypted conversation records contain a duplicate identity.');
    Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
  }
}

function separate(ledger) {
  const entities = new Map(Object.entries(ledger.encounters).map(([id, encounter]) => [
    id, { id, owner: encounter.thread === null ? { type: 'encounter', id } : { type: 'thread', id: encounter.thread },
      value: { format: 1, encounter, participants: Object.create(null), events: Object.create(null), holders: Object.create(null) } },
  ]));
  for (const key of ['participants', 'events', 'holders']) {
    for (const [id, record] of Object.entries(ledger[key])) {
      const entity = entities.get(key === 'holders' ? id.split('\u0000')[0] : record.encounter);
      if (!entity || (key === 'events' && record.thread != null && record.thread !== entity.value.encounter.thread)) return null;
      entity.value[key][id] = record;
    }
  }
  return entities;
}

function projectionPlan(projected, ledger, threads) {
  const next = separate(ledger);
  if (!next) return null;
  const old = new Map(projected.encounters.map((entry) => [entry.id, entry]));
  const present = new Set(projected.order);
  const final = new Set(threads.map(({id}) => String(id)));
  const remove = projected.order.filter((id) => !final.has(id));
  const oldThreads = new Map(projected.threads.map((thread) => [String(thread.id), thread]));
  const standalone = { create: [], destroy: [] };
  const encounters = { put: [], remove: [] };
  for (const [id, entry] of next) {
    const previous = old.get(id);
    if (!previous && entry.owner.type === 'encounter') standalone.create.push(id);
    if (!previous || !same(previous.value, entry.value)) {
      encounters.put.push(previous ? { ...entry, owner: previous.owner } : entry);
    }
  }
  for (const [id, {owner}] of old) {
    if (next.has(id)) continue;
    if (owner.type === 'encounter') standalone.destroy.push({ id, generation: owner.generation });
    else if (final.has(owner.id)) encounters.remove.push({ id, owner });
    // Thread removal destroys the owner, including all its encounters.
  }
  return {
    base: projected.base,
    operationId: newUuid(),
    logical: logicalOf(ledger),
    threads: {
      put: threads.filter((thread) => !same(thread, oldThreads.get(String(thread.id)))),
      create: [...final].filter((id) => !present.has(id)),
      remove,
      order: [...final],
    },
    encounters,
    standalone,
  };
}

function sameEntities(entries, ledger) {
  const source = separate(ledger);
  return source?.size === entries.length && entries.every((entry) => same(source.get(entry.id)?.value, entry.value));
}

export function createTypedEncounterStore({ vault, store, ledgerBlocked }) {
  let snapshot = null;
  let cachedView = null;
  function read() {
    const session = vault.vaultSession;
    if (!session || session.locked) return refused('locked', 'Unlock the vault to see conversation records.');
    if (snapshot?.session !== session || snapshot.seq !== session.lastSeq) {
      try { cachedView = { ok: true, ledger: materialize(session.chatEncounterView) }; }
      catch { cachedView = refused('typed-unreadable', 'The encrypted conversation records are unreadable.'); }
      snapshot = { session, seq: session.lastSeq };
    }
    return cachedView;
  }

  // options.allowDisable: only the turning-off conversion (T542) runs inside the vault's own turning-off transition; every other typed write is refused while it runs.
  async function critical(run, { allowDisable = false } = {}) {
    return store.critical(async () => {
      if (ledgerBlocked()) return refused('newer', 'The saved conversation records were made by a newer version and have been left as they are.');
      try {
        return await vault.withChatProjection(async (scope) => {
          let projected = scope.projection;
          async function write(ledger, threads, sourceGuard) {
            const plan = projectionPlan(projected, ledger, threads);
            if (!plan) return refused('unsupported-ownership', 'Some conversation records have no provable owner.');
            const { receipt, projection } = await scope.commit(plan, sourceGuard);
            if (receipt.status === 'committed') {
              projected = projection;
              return { ok: true, op: receipt.id, ledger: materialize(projected) };
            }
            if (receipt.status === 'not-written') {
              return refused(receipt.reason || 'write-failed', 'The encrypted conversation save did not complete. Try again.');
            }
            return refused('unknown-outcome', 'The encrypted save could not be confirmed. Check the conversation before trying again.', { unknown: { op: receipt.id } });
          }

          const raw = scope.readLegacy();
          if (scope.privateLegacy) return refused('private-legacy', 'The vault has a legacy private copy of the conversation records. It was kept for review.');
          if (raw != null) {
            const parsed = parseLedger(raw);
            if (!parsed.ok) return parsed;
            const source = parsed.ledger;
            if (source.intent) return refused('legacy-pending', 'The unencrypted conversation records contain an unfinished write. They were kept for recovery.');
            if (Object.keys(source).some((key) => !Object.hasOwn(emptyLedger(), key))) {
              return refused('unsupported-ownership', 'Some unencrypted conversation records cannot be assigned to an encrypted owner.');
            }
            // A prior conversion can have committed before the raw copy was
            // removed. Exact owner payload and logical counters prove that only
            // cleanup remains. Once typed writes diverge, no raw merge is safe.
            const alreadyConverted = projected.index.revision !== '0';
            if (alreadyConverted) {
              if (!same(logicalOf(source), projected.index.logical) || !sameEntities(projected.encounters, source)) return sourceChanged();
            } else {
              const liveIds = new Set(projected.order);
              if (Object.values(source.encounters).some(({thread}) => thread !== null && !liveIds.has(thread))) {
                return refused('missing-chat-owner', 'Some unencrypted conversation records refer to a missing chat. They were kept for review.');
              }
              const converted = await write(source, projected.threads, () => scope.readLegacy() === raw);
              if (!converted.ok) return converted;
              if (!same(logicalOf(source), projected.index.logical) || !sameEntities(projected.encounters, source)) return sourceChanged();
            }
            if (!scope.removeLegacy(raw)) return sourceChanged();
          }
          return await run({
            typed: true,
            coordinated: true,
            receipt: projected.index.committed ? { op: projected.index.committed.id, outcome: 'applied' } : null,
            read: () => ({ ok: true, ledger: materialize(projected) }),
            threads: projected.threads,
            write,
            // T542: write the plain ledger text for turning the vault off, read it back, and take it out again if the turning-off fails (see chat/vault/vault-store.mjs)
            convertForOff: (text) => scope.convertLedgerForOff(text),
            undoConvertForOff: (text) => scope.undoLedgerForOff(text),
          });
        }, { allowDisable });
      } catch (error) {
        return refused(error?.code || 'encrypted-storage', error?.message || 'The encrypted conversation records could not be accessed.');
      }
    });
  }

  return { read, critical };
}
