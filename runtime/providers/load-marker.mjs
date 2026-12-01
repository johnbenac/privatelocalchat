// The consumer owns the key and passes a coherent shared store (for example IndexedDB) and Web Locks.
// Reads must see the latest completed write from another tab. A localStorage cache cannot provide that guarantee.
// A stale completion cannot clear a marker from a newer approved attempt.
export function createLoadMarker({ storage, locks, key, randomId = () => globalThis.crypto.randomUUID() }) {
  if (!storage || typeof locks?.request !== "function" || typeof key !== "string" || !key) {
    throw new TypeError("createLoadMarker requires storage, Web Locks and a consumer-owned key");
  }
  const serialized = (action) => locks.request(key, { mode: "exclusive" }, action);
  return {
    pending: () => serialized(() => storage.getItem(key)),
    begin: ({ approvedAttempt = null } = {}) => serialized(async () => {
      const pendingAttempt = await storage.getItem(key);
      if (pendingAttempt !== approvedAttempt) {
        return { ok: false, reason: pendingAttempt === null ? "approval-expired" : "previous-load-unfinished", pendingAttempt };
      }
      const attempt = randomId();
      await storage.setItem(key, attempt);
      return { ok: true, attempt };
    }),
    complete: (attempt) => serialized(async () => {
      if (typeof attempt !== "string" || !attempt || await storage.getItem(key) !== attempt) return false;
      await storage.removeItem(key);
      return true;
    }),
  };
}
