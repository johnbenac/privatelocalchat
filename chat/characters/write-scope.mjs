// The durable write scope of the rich character store (board task T1290, docs/CHARACTER-STORE.md "The write scope").
//
// chat/characters/character-store.mjs changes nothing unless it is given `runWriteScope(fn, { guard })`: fn(mode) gets mode.readDurable(keys) -> { key: raw|null }
// (a FRESH read of the authoritative stored value) and mode.putKV(key, expectedRaw, nextRaw, { operationId }) -> { status: 'committed' | 'not-written' | 'unknown', observed }.
// This module makes that capability for the page. It is pure: the storage, the vault handle and the vault's write-mode function are injected, and it names no storage key
// (the key is the one the page already passes to the store).
//
//   vault ON  (vault.active)   the encrypted write mode of chat/vault/vault-store.mjs (`withWriteMode`), exactly as the vault reports it: it needs the unlocked session, the exclusive
//                              writer lease and an attached adapter, and refuses a blocked (newer format) or held key and a read-only tab. Those refusals are checked HERE first and thrown
//                              before anything is written (a code the store already reads as "nothing was written": write-refused). The plain path is NEVER used while the vault is on.
//   vault OFF                  a plain compare-and-swap on the page's storage (the browser's own while the vault is off):
//                                readDurable   a fresh storage read (never a copy the page kept)
//                                putKV         compare `expectedRaw` with a fresh read: a different value is not overwritten (`unknown`, with what is there);
//                                              write; read back. `committed` only when the read-back is exactly what was sent; a thrown write (quota) or an unchanged value after
//                                              the write (a refused or read-only storage) is `not-written`; anything else (another writer's value, an unreadable read-back) is `unknown`.
//   Nothing is swallowed into success: an error the scope cannot place is thrown to the store, which reports it as unconfirmed once a write began.
//
// The Web Lock "plc-characters" the store takes around every change is what orders writers across tabs; the compare-and-swap here is the check that a writer that slipped past it
// (a tab without the lock, another feature, a lost lock) is noticed instead of overwritten.
//
// FRESHNESS (T1666). The Web Lock orders the tabs, not what each tab's storage has RECEIVED: in WebKit a tab can hold the lock and still read the value from a few milliseconds
// ago, and then its compare (against that same stale read) passes and its write overwrites the previous tab's save (a lost update, seen with 4, 8 and 16 tabs). So the plain path
// proves the view fresh before it decides anything, against a small durable record in IndexedDB (chat/encounters/coordination.mjs, injected as `coordination`: it holds only a
// digest of the exact stored text, never a payload): acquire() waits a bounded time for a write that has provably landed to become visible and otherwise refuses with
// `stale-view` and writes nothing; begin() records the intended value BEFORE the write; beforeWrite() widens what the storage may hold; ack() acknowledges only a read-back
// that is exactly the written text. An interrupted earlier write is settled (resolve) from the exact text this tab reads. Without `coordination` the plain path refuses
// (`no-coordination`): it never falls back to the unproven compare-and-swap.

class RefusedBeforeWrite extends Error {
  constructor(code, message) { super(message); this.name = 'RefusedBeforeWrite'; this.code = code; }
}

const askGuard = (guard) => { if (guard === undefined || guard === null) return true; try { return guard() === true; } catch { return false; } };
const norm = (raw) => (raw === undefined ? null : raw);

/**
 * createCharacterWriteScope({ storage, vault, withWriteMode, key, feature? }) -> runWriteScope(fn, { guard })
 *   storage        the page's vault-aware storage: getItem / setItem. Reads and writes go through it only.
 *   vault          the page's vault handle (app): active, readOnly, exclusive, blocked (list of keys), held (list of { key })
 *   withWriteMode  chat/vault/vault-store.mjs withWriteMode(store, { feature, guard }, run)
 *   key            the one storage key of the characters (the page's)
 *   coordination   createCoordination({ backend, keys: [key], read }) (chat/encounters/coordination.mjs): the durable freshness record of the plain path (required there)
 */
export function createCharacterWriteScope({ storage, vault, withWriteMode, key, feature = 'plc-characters', coordination = null } = {}) {
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') throw new TypeError('A character write scope needs the page storage.');
  if (typeof key !== 'string' || !key) throw new TypeError('A character write scope needs the storage key.');

  let forgot = false;
  // What the vault says about this key, asked fresh each time. Returns the code of the first thing that forbids a write, or null.
  const forbidden = () => {
    if (!vault) return null;
    try {
      if (vault.readOnly) return 'read-only';
      if (Array.isArray(vault.blocked) && vault.blocked.includes(key)) return 'blocked';
      if (Array.isArray(vault.held) && vault.held.some((h) => h && h.key === key)) return 'held';
      if (vault.active && vault.exclusive !== true) return 'no-exclusive';
    } catch { return 'authority'; }
    return null;
  };

  function plainMode(guard) {
    const epoch = vault?.epoch;
    const allowed = () => !vault?.active && vault?.epoch === epoch && !forbidden() && askGuard(guard);
    const read = (k) => { const v = storage.getItem(k); return norm(v); };
    // A FRESH, proven view of the key: the durable freshness record agrees with what this tab reads (bounded wait for a landed write; otherwise nothing proceeds).
    async function proveFresh(k) {
      if (!coordination || k !== key) return { ok: false, code: 'no-coordination' };
      const held = await coordination.acquire();
      if (!held.ok) return { ok: false, code: held.code || 'stale-view' };
      if (!allowed()) return { ok: false, code: 'authority' };
      if (held.pending) {
        // an earlier writer of this key stopped between recording and acknowledging: settle it from the exact text this tab reads (it is one of the two recorded values)
        let raw; try { raw = read(k); } catch { return { ok: false, code: 'unreadable' }; }
        const target = held.pending.viewIndex === 1 ? 'forward' : 'start';
        const settled = await coordination.resolve({ target, texts: { [k]: raw }, order: [k], write: (kk, text) => { try { if (!allowed()) return false; if (text === null) { if (typeof storage.removeItem !== 'function') return false; storage.removeItem(kk); } else storage.setItem(kk, text); return read(kk) === text; } catch { return false; } } });   // text null = the key was absent before the interrupted save: put it back by removing it (never the text "null")
        if (!settled.ok) return { ok: false, code: settled.code || 'recovery-unproven' };
      }
      return { ok: true };
    }
    return {
      async readDurable(keys) {
        if (!allowed()) throw new RefusedBeforeWrite('authority', 'Not authorized to read.');
        const out = {};
        for (const k of [].concat(keys)) {
          const fresh = await proveFresh(String(k));
          if (!fresh.ok) throw new RefusedBeforeWrite(fresh.code, 'This tab cannot yet see the latest saved characters (' + fresh.code + '). Nothing was saved; try again.');
          if (!allowed()) throw new RefusedBeforeWrite('authority', 'Not authorized to read.');
          out[k] = read(String(k));
        }
        return out;
      },
      async putKV(k, expectedRaw, nextRaw, { operationId } = {}) {
        k = String(k);
        const base = { key: k, operationId };
        const why = forbidden();
        if (why) return { status: 'not-written', reason: why, ...base, observed: null };
        if (!allowed()) return { status: 'not-written', reason: 'authority', ...base, observed: null };
        const fresh = await proveFresh(k);
        if (!fresh.ok) return { status: 'not-written', reason: fresh.code, ...base, observed: null };
        const expected = norm(expectedRaw);
        if (!allowed()) return { status: 'not-written', reason: 'authority', ...base, observed: null };
        let before;
        try { before = read(k); } catch { return { status: 'not-written', reason: 'unreadable', ...base, observed: null }; }
        // Compare: a value that is not the one this change was computed from is another writer's and is never overwritten.
        if (before !== expected) return { status: 'unknown', reason: 'target-mismatch', ...base, observed: before };
        // 2. record the intention BEFORE the write, widen what the storage may hold, write, read back, acknowledge
        const begun = await coordination.begin([{ [k]: nextRaw }], { op: operationId || undefined });
        if (!begun.ok) return { status: 'not-written', reason: begun.code || 'coordination-unavailable', ...base, observed: before };
        if (!allowed()) return { status: 'not-written', reason: 'authority', ...base, observed: null };
        const widened = await coordination.beforeWrite(1);
        if (!allowed()) return { status: 'not-written', reason: 'authority', ...base, observed: null };
        if (!widened.ok) { await coordination.ack('rolled-back'); return { status: 'not-written', reason: widened.code || 'coordination-unavailable', ...base, observed: before }; }
        let current;
        try { current = read(k); } catch { return { status: 'not-written', reason: 'unreadable', ...base, observed: null }; }
        if (current !== before) return { status: 'unknown', reason: 'target-mismatch', ...base, observed: current };
        try { storage.setItem(k, nextRaw); } catch { await coordination.ack('rolled-back'); return { status: 'not-written', reason: 'write-failed', ...base, observed: before }; }
        let observed;
        try { observed = read(k); } catch { return { status: 'unknown', reason: 'readback-failed', ...base, observed: undefined }; }
        if (observed === nextRaw) {
          const acknowledged = await coordination.ack('applied');
          // Until the freshness record confirms the write, another tab may settle the open operation from its own view.
          if (!acknowledged.ok) return { status: 'unknown', reason: acknowledged.code || 'coordination-unavailable', ...base, observed };
          return allowed() ? { status: 'committed', ...base, observed } : { status: 'unknown', reason: 'authority', ...base, observed };
        }
        // The storage itself proves nothing changed (refused, read-only, blocked): not written. Anything else is somebody else's value.
        if (observed === expected) { await coordination.ack('rolled-back'); return { status: 'not-written', reason: 'refused', ...base, observed }; }
        return { status: 'unknown', reason: 'observed-other', ...base, observed };
      },
    };
  }

  return async function runWriteScope(fn, options = {}) {
    if (typeof fn !== 'function') throw new TypeError('runWriteScope needs a function.');
    const { guard } = options;
    if (vault?.active) {
      // the vault moves the key in and out of the browser's storage, which the freshness record knows nothing about: forget it while the vault is on (the next plain hold starts from what it reads)
      if (coordination && !forgot) { forgot = true; Promise.resolve(coordination.forget?.()).catch(() => {}); }
      if (typeof withWriteMode !== 'function') throw new RefusedBeforeWrite('no-store', 'The vault write mode is not available.');
      const why = forbidden();
      if (why) throw new RefusedBeforeWrite(why, 'The vault does not allow this write (' + why + ').');
      // The caller's guard is composed into the vault's own authority check: asked at every await and at the append.
      return withWriteMode(vault, { feature, guard: () => askGuard(guard) }, fn);
    }
    forgot = false;
    const why = forbidden();
    if (why) throw new RefusedBeforeWrite(why, 'The storage does not allow this write (' + why + ').');
    return fn(plainMode(guard));
  };
}
