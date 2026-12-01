// One durable local key under its feature lock, using the vault's receipt when active or the
// IndexedDB coordination record to prove and acknowledge the exact unencrypted text.
// The caller enters the scope before its feature lock, then invokes the mode inside that lock.

class RefusedBeforeWrite extends Error {
  constructor(code, message) { super(message); this.name = 'RefusedBeforeWrite'; this.code = code; }
}

const askGuard = (guard) => { if (guard === undefined || guard === null) return true; try { return guard() === true; } catch { return false; } };
const norm = (raw) => (raw === undefined ? null : raw);

export function createSingleKeyWriteScope({ storage, vault, withWriteMode, key, feature, coordination = null } = {}) {
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') throw new TypeError('A single-key write scope needs the page storage.');
  if (typeof key !== 'string' || !key) throw new TypeError('A single-key write scope needs the storage key.');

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
    const allowed = () => vault?.epoch === epoch && !vault?.active && !forbidden() && askGuard(guard);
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
          if (!fresh.ok) throw new RefusedBeforeWrite(fresh.code, 'This tab could not confirm the current saved value.');
          if (!allowed()) throw new RefusedBeforeWrite('authority', 'Not authorized to read.');
          out[k] = read(String(k));
        }
        return out;
      },
      async putKV(k, expectedRaw, nextRaw, { operationId, beforeCommit } = {}) {
        k = String(k);
        const base = { key: k, operationId };
        const why = forbidden();
        if (why) return { status: 'not-written', reason: why, ...base, observed: null };
        if (!allowed()) return { status: 'not-written', reason: 'authority', ...base, observed: null };
        if (!askGuard(beforeCommit)) return { status: 'not-written', reason: 'handoff-expired', ...base, observed: null };
        const fresh = await proveFresh(k);
        if (!fresh.ok) return { status: 'not-written', reason: fresh.code, ...base, observed: null };
        const expected = norm(expectedRaw);
        if (!allowed()) return { status: 'not-written', reason: 'authority', ...base, observed: null };
        let before;
        try { before = read(k); } catch { return { status: 'not-written', reason: 'unreadable', ...base, observed: null }; }
        // Compare: a value that is not the one this change was computed from is another writer's and is never overwritten.
        if (before !== expected) return { status: 'unknown', reason: 'target-mismatch', ...base, observed: before };
        if (!askGuard(beforeCommit)) return { status: 'not-written', reason: 'handoff-expired', ...base, observed: before };
        // 2. record the intention BEFORE the write, widen what the storage may hold, write, read back, acknowledge
        const begun = await coordination.begin([{ [k]: nextRaw }], { op: operationId || undefined });
        if (!begun.ok) return { status: 'not-written', reason: begun.code || 'coordination-unavailable', ...base, observed: before };
        if (!allowed()) return { status: 'not-written', reason: 'authority', ...base, observed: before };
        const widened = await coordination.beforeWrite(1);
        // A transition ends this mode's authority over the raw key and its record.
        if (!allowed()) return { status: 'not-written', reason: 'authority', ...base, observed: before };
        if (!widened.ok) {
          await coordination.ack('rolled-back');
          return { status: 'not-written', reason: widened.code || 'coordination-unavailable', ...base, observed: before };
        }
        let current;
        try { current = read(k); } catch { return { status: 'not-written', reason: 'unreadable', ...base, observed: null }; }
        if (current !== before) return { status: 'unknown', reason: 'target-mismatch', ...base, observed: current };
        if (!askGuard(beforeCommit)) {
          await coordination.ack('rolled-back');
          return { status: 'not-written', reason: 'handoff-expired', ...base, observed: before };
        }
        try { storage.setItem(k, nextRaw); } catch { await coordination.ack('rolled-back'); return { status: 'not-written', reason: 'write-failed', ...base, observed: before }; }
        let observed;
        try { observed = read(k); } catch { return { status: 'unknown', reason: 'readback-failed', ...base, observed: undefined }; }
        if (observed === nextRaw) {
          const acknowledged = await coordination.ack('applied');
          if (!allowed()) return { status: 'unknown', reason: 'authority', ...base, observed };
          // Until the freshness record confirms the write, another tab may settle the open operation from its own view.
          return acknowledged.ok ? { status: 'committed', ...base, observed } : { status: 'unknown', reason: acknowledged.code || 'coordination-unavailable', ...base, observed };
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
      if (coordination && !forgot) {
        forgot = true;
        Promise.resolve(coordination.forget?.()).catch(() => {});
      }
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
