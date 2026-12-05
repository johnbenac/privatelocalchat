// SPDX-License-Identifier: AGPL-3.0-only
// The embedding family's contract (T910), pure: no DOM, no window global, no import. It is what a page, a Worker and a test all read, so the three cannot
// disagree about what a model manifest must carry, what an `embed` request may say, or what a returned vector must look like.
// The engine that runs it is embedding-engine.mjs; the design is docs/EMBEDDING-FAMILY.md.

export const EMBEDDING_CONTRACT = "model-runtime/embedding/1";
export const EMBEDDING_ENGINE = "embedding";
export const EMBEDDING_ENGINE_VERSION = "embedding-engine/1";
/** A vector's length may differ from 1 by this much and still count as "normalised" (a real int8 model measured 1.0000000007: float32 rounding, not a defect). */
export const NORM_TOLERANCE = 1e-3;

export const EMBEDDING_TASKS = Object.freeze(["query", "document"]);
/** A model manifest carries exactly one of each of these roles ... */
export const EMBEDDING_ROLES_REQUIRED = Object.freeze(["model", "tokenizer", "config"]);
/** ... and at most one of each of these. Any other role is refused (a closed set: a new role is a new engine version). */
export const EMBEDDING_ROLES_OPTIONAL = Object.freeze(["model-data", "tokenizer-config", "special-tokens", "licence"]);

/** Stable reasons, frozen and additive only (a consumer's test can assert that every one has wording). */
export const EMBEDDING_REASONS = Object.freeze([
  // the request
  "unknown-operation", "not-loaded", "busy", "unknown-key", "texts-missing", "texts-not-array", "text-not-string", "text-empty", "too-many-texts", "text-too-long", "task-unknown",
  // the model manifest and the load
  "manifest-invalid", "engine-mismatch", "role-missing", "role-duplicate", "role-unknown", "artifact-invalid", "dimension-invalid", "prompts-invalid", "limits-invalid",
  "model-mismatch", "config-key-unknown", "threads-invalid", "services-missing", "already-loaded", "read-invalid", "size-mismatch", "digest-mismatch", "encoder-invalid", "encoder-dimension-mismatch", "tokenizer-unsupported", "encoder-load-failed",
  // what the encoder returned
  "shape-invalid", "count-mismatch", "dimension-mismatch", "not-finite", "zero-vector", "not-normalised", "truncated-invalid"
]);

/** The one error type of the family. `code` is stable and maps to a provider error class in embedding-engine.mjs (embeddingHooks); `reason` is one of EMBEDDING_REASONS. */
export class EmbeddingError extends Error {
  constructor(code, reason, message, detail = null) {
    super(message);
    this.name = "EmbeddingError";
    this.code = code;
    this.reason = reason;
    this.detail = detail;
  }
}
const config = (reason, message, detail) => new EmbeddingError("embed-config-invalid", reason, message, detail);
const request = (reason, message, detail) => new EmbeddingError("embed-request-invalid", reason, message, detail);
const output = (reason, message, detail) => new EmbeddingError("embed-output-invalid", reason, message, detail);
export const pinMismatch = (reason, file) => new EmbeddingError("embed-pin-mismatch", reason, `cache-corrupt: ${file.name} (${file.role}) ${reason === "size-mismatch" ? "size mismatch" : reason === "digest-mismatch" ? "checksum mismatch" : "was not returned as bytes"}`, { name: file.name, role: file.role });

const isInt = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const HEX64 = /^[0-9a-f]{64}$/;

/**
 * Check a model manifest ({descriptor, view}, see manifest-view.mjs) for this engine and return what the engine needs, frozen. Throws EmbeddingError("embed-config-invalid").
 * Nothing is defaulted: a missing limit, prompt or dimension is a refusal, so two hosts cannot disagree by guessing.
 */
export function validateEmbeddingManifest(manifest) {
  const descriptor = manifest?.descriptor, view = manifest?.view;
  if (!descriptor || typeof descriptor !== "object" || !view || typeof view !== "object") throw config("manifest-invalid", "An embedding model needs a manifest with a descriptor and a view.");
  if (descriptor.runtime?.engine !== EMBEDDING_ENGINE || descriptor.runtime?.version !== EMBEDDING_ENGINE_VERSION) {
    throw config("engine-mismatch", `The manifest is not for the ${EMBEDDING_ENGINE_VERSION} engine.`);
  }
  const id = descriptor.resource?.id, revision = descriptor.resource?.revision;
  if (typeof id !== "string" || !id || typeof revision !== "string" || !revision) throw config("manifest-invalid", "The manifest needs a resource id and revision.");
  const artifacts = descriptor.artifacts;
  if (!Array.isArray(artifacts) || !artifacts.length) throw config("artifact-invalid", "The manifest lists no files.");
  const known = new Set([...EMBEDDING_ROLES_REQUIRED, ...EMBEDDING_ROLES_OPTIONAL]);
  const byRole = new Map(); const names = new Set(); const files = [];
  for (const a of artifacts) {
    if (!a || typeof a.name !== "string" || !a.name || names.has(a.name) || !isInt(a.bytes, 1, Number.MAX_SAFE_INTEGER) || !HEX64.test(a.sha256 ?? "")) {
      throw config("artifact-invalid", `Every file needs a unique name, a size and a lowercase SHA-256: ${String(a?.name)}.`);
    }
    if (!known.has(a.role)) throw config("role-unknown", `The role ${String(a.role)} is not one this engine version reads.`, { role: a.role });
    if (byRole.has(a.role)) throw config("role-duplicate", `The role ${a.role} appears twice.`, { role: a.role });
    names.add(a.name); byRole.set(a.role, true);
    files.push(Object.freeze({ role: a.role, name: a.name, bytes: a.bytes, sha256: a.sha256 }));
  }
  for (const role of EMBEDDING_ROLES_REQUIRED) if (!byRole.has(role)) throw config("role-missing", `The manifest has no ${role} file.`, { role });

  const io = view.io;
  const inputs = io?.inputs, outputs = io?.outputs;
  if (!Array.isArray(inputs) || inputs.length !== 1 || inputs[0]?.kind !== "text" || !Array.isArray(outputs) || outputs.length !== 1 || outputs[0]?.kind !== "embedding") {
    throw config("manifest-invalid", "view.io must be one text input and one embedding output.");
  }
  const out = outputs[0];
  if (!isInt(out.dimension, 1, 4096)) throw config("dimension-invalid", "The output dimension must be a whole number from 1 to 4096.");
  if (out.dtype !== "float32" || typeof out.normalized !== "boolean") throw config("manifest-invalid", "The output must declare dtype float32 and whether it is normalised.");
  const tasks = inputs[0].tasks;
  if (!tasks || typeof tasks !== "object" || Object.keys(tasks).sort().join() !== [...EMBEDDING_TASKS].sort().join() ||
      !EMBEDDING_TASKS.every((t) => typeof tasks[t] === "string" && tasks[t].length <= 512)) {
    throw config("prompts-invalid", "view.io.inputs[0].tasks must give the query and document prompts as strings (the document prompt may be empty).");
  }
  const limits = inputs[0].limits;
  if (!limits || !isInt(limits.maxTexts, 1, 4096) || !isInt(limits.maxChars, 1, 100000) || !isInt(limits.maxBatch, 1, 256)) {
    throw config("limits-invalid", "view.io.inputs[0].limits needs maxTexts (1 to 4096), maxChars (1 to 100000) and maxBatch (1 to 256).");
  }
  return Object.freeze({
    id, revision, files: Object.freeze(files), dimension: out.dimension, normalized: out.normalized,
    tasks: Object.freeze({ query: tasks.query, document: tasks.document }),
    limits: Object.freeze({ maxTexts: limits.maxTexts, maxChars: limits.maxChars, maxBatch: limits.maxBatch })
  });
}

const REQUEST_KEYS = new Set(["invocationId", "texts", "task"]);
/** Check an `embed` request against the model's limits. Returns {texts, task}; throws EmbeddingError("embed-request-invalid") before any work is done. */
export function validateEmbedRequest(req, model) {
  if (!req || typeof req !== "object") throw request("texts-missing", "An embed request needs a list of texts.");
  for (const key of Object.keys(req)) if (!REQUEST_KEYS.has(key)) throw request("unknown-key", `The embed request has no field ${key}.`, { key });
  if (!("texts" in req)) throw request("texts-missing", "An embed request needs a list of texts.");
  const texts = req.texts;
  if (!Array.isArray(texts)) throw request("texts-not-array", "texts must be a list of strings.");
  if (!texts.length) throw request("texts-missing", "texts must hold at least one text.");
  if (texts.length > model.limits.maxTexts) throw request("too-many-texts", `At most ${model.limits.maxTexts} texts are accepted in one request; this one has ${texts.length}.`, { limit: model.limits.maxTexts, count: texts.length });
  const task = req.task === undefined ? "document" : req.task;
  if (!EMBEDDING_TASKS.includes(task)) throw request("task-unknown", `task must be one of ${EMBEDDING_TASKS.join(", ")}.`, { task: String(task) });
  const copy = new Array(texts.length);
  for (let i = 0; i < texts.length; i++) {
    const t = texts[i];
    if (typeof t !== "string") throw request("text-not-string", `Text ${i} is not a string.`, { index: i });
    if (!t.trim()) throw request("text-empty", `Text ${i} is empty.`, { index: i });
    if (t.length > model.limits.maxChars) throw request("text-too-long", `Text ${i} has ${t.length} characters; at most ${model.limits.maxChars} are accepted.`, { index: i, limit: model.limits.maxChars });
    copy[i] = t;
  }
  return { texts: copy, task };
}

export const l2norm = (v) => { let s = 0; for (let i = 0; i < v.length; i++) s += v[i] * v[i]; return Math.sqrt(s); };

/**
 * Turn what an encoder returned for one batch into ONE fresh flat Float32Array (count * dimension) and the batch-local indices of the texts it truncated, checking every
 * promise of the contract. The copy is the engine's own, so transferring it can never detach a buffer the encoder still holds.
 * Accepted shapes: an array of vectors, one flat Float32Array, or {vectors, truncated: boolean[]}. Throws EmbeddingError("embed-output-invalid").
 */
export function batchFromEncoder(returned, { count, dimension, normalized }) {
  let vectors = returned, truncatedFlags = null;
  if (returned && !Array.isArray(returned) && !ArrayBuffer.isView(returned) && typeof returned === "object") { vectors = returned.vectors; truncatedFlags = returned.truncated ?? null; }
  const flat = new Float32Array(count * dimension);
  if (Array.isArray(vectors)) {
    if (vectors.length !== count) throw output("count-mismatch", `The encoder returned ${vectors.length} vectors for ${count} texts.`, { count, returned: vectors.length });
    for (let i = 0; i < count; i++) {
      const v = vectors[i];
      if (!v || typeof v.length !== "number" || typeof v === "string") throw output("shape-invalid", `Vector ${i} is not a list of numbers.`, { index: i });
      if (v.length !== dimension) throw output("dimension-mismatch", `Vector ${i} has ${v.length} numbers; the model declares ${dimension}.`, { index: i, dimension, returned: v.length });
      try { flat.set(v, i * dimension); } catch { throw output("shape-invalid", `Vector ${i} holds a value that is not a number.`, { index: i }); }
    }
  } else if (ArrayBuffer.isView(vectors) && !(vectors instanceof DataView)) {
    if (vectors.length !== flat.length) throw output("shape-invalid", `The encoder returned ${vectors.length} numbers for ${count} texts of ${dimension}.`, { expected: flat.length, returned: vectors.length });
    try { flat.set(vectors); } catch { throw output("shape-invalid", "The encoder returned values that are not numbers."); }
  } else {
    throw output("shape-invalid", "The encoder returned neither a list of vectors nor a Float32Array.");
  }
  for (let i = 0; i < count; i++) {
    const v = flat.subarray(i * dimension, (i + 1) * dimension);
    for (let j = 0; j < dimension; j++) if (!Number.isFinite(v[j])) throw output("not-finite", `Vector ${i} holds a value that is not a finite number.`, { index: i });
    const norm = l2norm(v);
    if (norm === 0) throw output("zero-vector", `Vector ${i} is all zeros.`, { index: i });
    if (normalized && !(Math.abs(norm - 1) <= NORM_TOLERANCE)) throw output("not-normalised", `Vector ${i} has length ${norm}, but the model declares unit length (tolerance ${NORM_TOLERANCE}).`, { index: i, norm });
  }
  const truncated = [];
  if (truncatedFlags !== null) {
    if (!Array.isArray(truncatedFlags) || truncatedFlags.length !== count || truncatedFlags.some((f) => typeof f !== "boolean")) throw output("truncated-invalid", "truncated must be one true or false per text.");
    truncatedFlags.forEach((f, i) => { if (f) truncated.push(i); });
  }
  return { flat, truncated };
}

/** The vectors of one streamed part as views into its buffer (no copy). */
export function vectorsOfPart(part) {
  const out = [];
  for (let i = 0; i < part.count; i++) out.push(part.vectors.subarray(i * part.dimension, (i + 1) * part.dimension));
  return out;
}
