// What may a device be told about a kind of model, as data. Pure: no DOM, no storage, no words for a screen. The preparer asks it which reference of a kind to use here
// and whether the kind can run at all; everything else it says is ADVISORY (a code and the numbers behind it) and never stops a download or a load.
//   text       unchanged: the choice is auto-tier.mjs (pickTier); this module says nothing about text.
//   speech     small files, runs on WebAssembly: blocked only without WebAssembly.
//   image      needs WebGPU and nothing else is a gate. A phone, a small graphics buffer or little memory are advisories: the measured limits (docs/PREPARE-DEVICE.md)
//              are recorded, not enforced, so a desktop is never refused by a number and a phone is told the truth.
//   embedding  small files, runs on WebAssembly: blocked only without WebAssembly.
import { isMobileDevice } from "./auto-tier.mjs";
import { DEVICE_MEMORY_CAP_GB, memoryBelowPeak } from "./capability-probe.mjs";
export { DEVICE_MEMORY_CAP_GB };

/** The kinds of model a preparer knows. `text` is the original path; the others use a file-set host. */
export const KINDS = Object.freeze(["text", "speech", "image", "embedding"]);
export const isKind = (kind) => KINDS.includes(kind);
/** The kinds a file-set host or the download recovery's `kinds` may name: every kind but `text` (the model host), plus `language`, a language model whose files a file-set host keeps. */
export const FILE_SET_KINDS = Object.freeze(["speech", "image", "embedding", "language"]);
export const isFileSetKind = (kind) => FILE_SET_KINDS.includes(kind);

/** Measured, not promised: Tiny SD peaked near 10 GB on a Mac, and an iPhone 15 Pro reported a 1 GiB largest buffer (T214 notes). Advisory data only. */
export const IMAGE_PEAK_NOTE = Object.freeze({ peakBytes: 10_000_000_000, basis: "measured on a Mac with Chromium (T214), one device" });
const GIB = 2 ** 30;

/**
 * What this device can do with a kind. `ok: false` means the kind cannot run here at all (`reason` is a stable code); `ok: true` may still carry `advisory`: a list of `{code, ...numbers}`.
 * `env` is the capability probe's record (capability-probe.mjs). Unknown kinds are refused with a TypeError, so a typo is not a quiet "fine".
 */
export function deviceVerdict({ kind, env, userAgent = "", maxTouchPoints = 0, peakBytes = null }) {
  if (!isKind(kind) && kind !== "language") throw new TypeError(`deviceVerdict: unknown kind ${String(kind)}`);
  const advisory = [];
  if (kind === "text") return { kind, ok: true, reason: null, advisory };
  if (kind === "image") {
    const gpu = env?.webgpu;
    if (!gpu?.available) return { kind, ok: false, reason: "no-webgpu", advisory };
    if (gpu.isFallbackAdapter) advisory.push({ code: "software-adapter" });
    if (gpu.shaderF16 === false) advisory.push({ code: "no-shader-f16" });
    if (gpu.maxBufferSize > 0 && gpu.maxBufferSize <= GIB) advisory.push({ code: "buffer-limit", maxBufferSize: gpu.maxBufferSize });
    if (isMobileDevice(userAgent, maxTouchPoints)) advisory.push({ code: "phone" });
    const peak = peakBytes ?? IMAGE_PEAK_NOTE.peakBytes;
    // navigator.deviceMemory is Chromium-only, rounded to a power of two and CAPPED at 8: a reading of 8 means "eight or more", so only a reading BELOW the cap says anything.
    const memory = env?.deviceMemoryGB;
    if (memoryBelowPeak(memory, peak)) advisory.push({ code: "memory-below-peak", deviceMemoryGB: memory, peakBytes: peak });
    if (memory == null || memory === DEVICE_MEMORY_CAP_GB) {
      advisory.push({
        code: "memory-unknown",
        peakBytes: peak,
        basis: peakBytes == null ? IMAGE_PEAK_NOTE.basis : "model manifest",
      });
    }
    return { kind, ok: true, reason: null, advisory };
  }
  // speech, embedding and language: WebAssembly
  if (!env?.wasm?.available) return { kind, ok: false, reason: "no-wasm", advisory };
  if (env.deviceMemoryGB != null && env.deviceMemoryGB < 1) advisory.push({ code: "low-memory", deviceMemoryGB: env.deviceMemoryGB });
  return { kind, ok: true, reason: null, advisory };
}

/**
 * Which reference of a non-text kind should this device use. `refs` is the preparer's list in order of preference; an installed one wins, then the host's selection, then the first.
 * `{tier, reason, advisory}`: `tier` is null when the kind cannot run here (`reason` is then the verdict's code).
 */
export function chooseRef({ kind, refs, installed = {}, selection = null, env, userAgent = "", maxTouchPoints = 0, peakBytes = null, peakBytesFor = () => peakBytes }) {
  const candidates = Array.isArray(refs) ? refs : [];
  const ready = candidates.find((ref) => installed[ref] === true);
  const selected = candidates.includes(selection) ? selection : null;
  const tier = ready ?? selected ?? candidates[0] ?? null;
  const verdict = deviceVerdict({ kind, env, userAgent, maxTouchPoints, peakBytes: tier === null ? peakBytes : peakBytesFor(tier) });
  if (!verdict.ok) return { tier: null, reason: verdict.reason, advisory: verdict.advisory };
  const reason = tier === null ? "no-reference" : ready !== undefined ? "installed" : selected !== null ? "selected" : "device";
  return { tier, reason, advisory: verdict.advisory };
}
