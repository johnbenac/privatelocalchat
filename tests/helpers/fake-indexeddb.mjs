// A small fake of the IndexedDB surface chat/encounters/coordination.mjs idbBackend() uses (open, onupgradeneeded, transaction, objectStore get/put/delete, oncomplete),
// shared by every "tab" that is given the same factory. Databases are separate by NAME. Transactions of one database run one at a time in the order they were created and
// complete on a later task, so a readwrite transaction is atomic against every other tab's transactions: the property the real browser gives (T1666).
// `log` records every open() name, so a test can see which database a backend used.
export function createFakeIndexedDB() {
  const databases = new Map();
  const log = [];
  const dbOf = (name) => { let d = databases.get(name); if (!d) { d = { stores: new Map(), tail: Promise.resolve(), version: 0 }; databases.set(name, d); } return d; };
  const later = () => new Promise((resolve) => setImmediate(resolve));
  const request = () => ({ result: undefined, onsuccess: null, onerror: null });
  return {
    log,
    databases,
    open(name, version) {
      log.push(name);
      const req = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
      setImmediate(() => {
        const d = dbOf(name);
        const db = {
          onversionchange: null,
          objectStoreNames: { contains: (s) => d.stores.has(s) },
          createObjectStore: (s) => { d.stores.set(s, new Map()); },
          close() {},
          transaction(storeName, mode) {
            if (!d.stores.has(storeName)) throw new Error('NotFoundError: no object store ' + storeName);
            const tx = { oncomplete: null, onerror: null, onabort: null, error: null, ops: [], aborted: false, abort() { tx.aborted = true; } };
            const map = d.stores.get(storeName);
            const enqueue = (run) => { const r = request(); tx.ops.push({ run, r }); return r; };
            tx.objectStore = () => ({
              get: (k) => enqueue(() => (map.has(k) ? JSON.parse(JSON.stringify(map.get(k))) : undefined)),
              put: (v, k) => enqueue(() => { map.set(k, JSON.parse(JSON.stringify(v))); return k; }),
              delete: (k) => enqueue(() => { map.delete(k); return undefined; }),
            });
            d.tail = d.tail.then(async () => {
              await later();
              // operations may be added by the callbacks of earlier ones (the compare-and-set does): run until none is left
              while (tx.ops.length && !tx.aborted) {
                const { run, r } = tx.ops.shift();
                r.result = run();
                if (typeof r.onsuccess === 'function') r.onsuccess({ target: r });
                await Promise.resolve();
              }
              await later();
              if (tx.aborted) { if (typeof tx.onabort === 'function') tx.onabort(); } else if (typeof tx.oncomplete === 'function') tx.oncomplete();
            });
            return tx;
          },
        };
        req.result = db;
        if (d.version < (version || 1)) { d.version = version || 1; if (typeof req.onupgradeneeded === 'function') req.onupgradeneeded(); }
        if (typeof req.onsuccess === 'function') req.onsuccess();
      });
      return req;
    },
    deleteDatabase(name) { const q = request(); setImmediate(() => { databases.delete(name); if (typeof q.onsuccess === 'function') q.onsuccess(); }); return q; },
  };
}
