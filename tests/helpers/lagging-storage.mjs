// The browser's storage as several tabs see it (T1666, shared by the character write scope tests): one shared backing, but another tab's write is seen only after `lag` of this tab's
// own reads (the WebKit behaviour found by the first real macOS run); a tab sees its own writes at once. Adapted from the storage fake of tests/character-write-scope-freshness.test.mjs.
export const backing = () => ({ map: new Map(), version: 0 });
export function tab(shared, lagOf) {
  let seenVersion = 0, seenValue = null, lagLeft = 0;
  const s = {
    reads: 0,
    getItem(k) {
      s.reads += 1;
      if (s.lostReplyNext && s.justWrote) { s.lostReplyNext = false; s.justWrote = false; throw new Error('read failed after the write'); }
      if (shared.version > seenVersion && lagLeft === 0 && s.pending === undefined) { s.pending = lagOf(); lagLeft = s.pending; }
      if (shared.version > seenVersion) { if (lagLeft > 0) { lagLeft -= 1; return seenValue; } seenVersion = shared.version; seenValue = shared.map.has(k) ? shared.map.get(k) : null; s.pending = undefined; }
      return seenValue;
    },
    removeItem(k) { shared.map.delete(k); shared.version += 1; s.justWrote = true; seenVersion = shared.version; seenValue = null; s.pending = undefined; lagLeft = 0; },
    setItem(k, v) { shared.map.set(k, String(v)); shared.version += 1; s.justWrote = true; seenVersion = shared.version; seenValue = String(v); s.pending = undefined; lagLeft = 0; },
  };
  return s;
}
// the behaviour before the fix: the Web Lock only (every freshness question answered "yes", nothing recorded)
export const lockOnly = () => ({ acquire: async () => ({ ok: true }), begin: async () => ({ ok: true }), beforeWrite: async () => ({ ok: true }), ack: async () => ({ ok: true }), resolve: async () => ({ ok: true }), forget: async () => true });
export const idleVault = () => ({ active: false, readOnly: false, exclusive: false, blocked: [], held: [] });
