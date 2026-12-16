// The on-device image model as a resident of the memory manager (runtime/memory-manager.mjs, docs/MODEL-MEMORY-PLAN.md).
// It does not load the engine itself and it does not draw: the page (T1596) gives it `loadEngine`, which builds the engine, and calls `use(work)` for each picture.
// What it does is the manager's contract for this model kind:
//   state()          "unloaded" | "loading" | "loaded" | "faulted"   (the engine is in memory only while it is "loaded")
//   isBusy()         true while the engine is loading or `work` is running: the manager waits for it, never unloads under it
//   unload()         drop the engine (the downloaded files stay); safe when idle; refuses while busy
//   estimateBytes()  the published Tiny SD peak, an advisory number (never a promise, never a gate)
//   use(work)        acquire the device (with "One model at a time" on, every other model is unloaded first), load the engine if needed, run, release
// Nothing is switched for the person: a failure is offered the switch (memory.offerFailure), and with the switch off the app just tries and says what happens.
import { IMAGE_PEAK_NOTE } from "../../runtime/providers/device-policy.mjs";

export const IMAGE_RESIDENT_ID = "image";
const GB = (n) => (n / 1e9).toFixed(0) + " GB";

/** The plain size note shown before the engine loads: the peak is measured on one device and is only a guide. */
export function memoryNote(label = "The image model", peakBytes = IMAGE_PEAK_NOTE.peakBytes) {
  void label; // the sentence is about drawing, not about a named model (Brand's wording, docs/IMAGE-GENERATION-PLAN.md section 14)
  return `Drawing needs a lot of memory. On one computer it peaked near ${GB(peakBytes)}. Your device may need more or less.`;
}

export function createImageResident({ memory, loadEngine, label = "the image model", id = IMAGE_RESIDENT_ID, peakBytes = IMAGE_PEAK_NOTE.peakBytes, onNote = () => {} } = {}) {
  if (!memory) throw new TypeError("createImageResident needs the memory manager");
  if (typeof loadEngine !== "function") throw new TypeError("createImageResident needs loadEngine()");
  let engine = null, state = "unloaded", working = 0, loading = null, lastError = null;
  const set = (s) => { state = s; memory.notify?.(); };

  async function ensureLoaded() {
    if (engine) return engine;
    if (!loading) {
      set("loading");
      onNote(memoryNote(label, peakBytes));
      loading = (async () => {
        try { engine = await loadEngine(); lastError = null; set("loaded"); return engine; }
        catch (e) { engine = null; lastError = e; set("faulted"); memory.offerFailure?.("image", label); throw e; }
        finally { loading = null; }
      })();
    }
    return loading;
  }

  const resident = {
    id, kind: "image", label,
    state: () => state,
    isBusy: () => working > 0 || loading !== null,
    estimateBytes: () => peakBytes,
    /** The advisory estimate (same number as estimateBytes), for a note shown before loading. */
    light: () => ({ peakBytes, basis: IMAGE_PEAK_NOTE.basis, note: memoryNote(label, peakBytes) }),
    async unload() {
      if (working > 0 || loading) return false;
      const e = engine; engine = null;
      if (state !== "unloaded") set("unloaded");
      try { await e?.unload?.(); } catch { /* it is dropped anyway */ }
      return true;
    },
    get lastError() { return lastError; },
    /** Load the engine now (acquires the device first). Resolves when it is in memory. */
    async load({ signal } = {}) {
      const lease = await memory.acquire(id, { reason: "load", signal });
      try { await ensureLoaded(); } finally { lease.release(); }
    },
    /** Do one piece of work with the engine: acquire, load if needed, run, release. */
    async use(work, { signal } = {}) {
      const lease = await memory.acquire(id, { reason: "draw", signal });
      working++;
      try { return await work(await ensureLoaded()); }
      finally { working--; lease.release(); memory.notify?.(); }
    },
  };
  resident.unregister = memory.register(resident);
  return resident;
}
