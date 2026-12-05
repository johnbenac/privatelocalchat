// SPDX-License-Identifier: AGPL-3.0-only
// Optional engine (T910): the embedding family. It is NOT in the default registry, and the default host fetches nothing for it.
// The consumer supplies what only it can: a verified byte reader, SHA-256, and an encoder (tokenizer + ONNX session) built from the verified bytes.
// This module owns what must be the same for every consumer: the pinned manifest, the request limits, the task prompts, one invocation at a time,
// abort at every boundary, and the check of every vector before it leaves (embedding-core.mjs).
//
//   registerEmbedding(registry, { manifest, readVerified, sha256, createEncoder })
//     readVerified(file, {signal}) -> Uint8Array          the file's bytes from the consumer's cache or source
//     sha256(bytes)               -> lowercase hex        the engine hashes every file itself; it does not take the reader's word
//     createEncoder({files, model, signal, threads}) -> encoder    files: Map(role -> {file, bytes}); model: the validated summary
//     encoder: { dimension, encode(texts, {task, signal}) -> vectors | {vectors, truncated}, release() }
//
// The operation is `embed`; its parts are {offset, count, dimension, vectors: Float32Array(count * dimension), truncated: number[]} in input order, one per batch.
// (one line on purpose: tools/import-closure.mjs reads imports line by line, and a missed import would leave a file out of docs/FILE-LISTS.json)
import { EMBEDDING_CONTRACT, EMBEDDING_ENGINE_VERSION, EmbeddingError, validateEmbeddingManifest, validateEmbedRequest, batchFromEncoder, pinMismatch } from "./embedding-core.mjs";

const LOAD_KEYS = new Set(["modelId", "revision", "threads", "adapter", "knobs"]);
const configError = (reason, message, detail) => new EmbeddingError("embed-config-invalid", reason, message, detail);

export function registerEmbedding(registry, { manifest, readVerified, sha256, createEncoder, name = "embedding", maxThreads = 1 } = {}) {
  const model = validateEmbeddingManifest(manifest);
  if (![readVerified, sha256, createEncoder].every((f) => typeof f === "function")) throw configError("services-missing", "The embedding engine needs a verified reader, SHA-256 and an encoder factory.");
  if (!Number.isInteger(maxThreads) || maxThreads < 1 || maxThreads > 4) throw configError("threads-invalid", "maxThreads must be a whole number from 1 to 4.");
  const readable = model.files.filter((f) => f.role !== "licence");   // a licence text travels with a bundle; loading never reads it
  const summary = Object.freeze({ id: model.id, revision: model.revision, dimension: model.dimension, normalized: model.normalized, tasks: model.tasks, limits: model.limits });

  return registry.register(name, {
    kind: "embedding", group: "embedding", ops: ["embed"], engineVersions: [EMBEDDING_ENGINE_VERSION], license: "AGPL-3.0-only",
    createAdapter() {
      let state, loading, active;
      return {
        async load(config = {}) {
          for (const key of Object.keys(config)) if (!LOAD_KEYS.has(key)) throw configError("config-key-unknown", `The load config has no field ${key}.`, { key });
          if (config.modelId !== model.id || config.revision !== model.revision) throw configError("model-mismatch", "Select the pinned embedding model revision.");
          if (state || loading) throw configError("already-loaded", "Unload the existing embedding session first.");
          const { threads = 1 } = config;
          if (!Number.isInteger(threads) || threads < 1 || threads > maxThreads) throw configError("threads-invalid", `threads must be a whole number from 1 to ${maxThreads}.`);
          const controller = new AbortController();
          const { signal } = controller;
          const done = Promise.resolve().then(async () => {
            const files = new Map();
            for (const file of readable) {
              signal.throwIfAborted();
              const bytes = await readVerified({ ...file }, { signal });
              signal.throwIfAborted();
              if (!(bytes instanceof Uint8Array)) throw pinMismatch("read-invalid", file);
              if (bytes.byteLength !== file.bytes) throw pinMismatch("size-mismatch", file);
              const digest = await sha256(bytes);
              signal.throwIfAborted();
              if (digest !== file.sha256) throw pinMismatch("digest-mismatch", file);
              files.set(file.role, { file: { ...file }, bytes });
            }
            const encoder = await createEncoder({ files, model: summary, signal, threads });
            try {
              if (!encoder || typeof encoder.encode !== "function" || typeof encoder.release !== "function") throw configError("encoder-invalid", "The encoder needs encode() and release().");
              if (encoder.dimension !== model.dimension) throw configError("encoder-dimension-mismatch", `The encoder gives ${String(encoder.dimension)} numbers; the model declares ${model.dimension}.`, { declared: model.dimension, encoder: encoder.dimension });
              signal.throwIfAborted();
            } catch (error) {
              try { await encoder?.release?.(); } catch { /* the load failed already */ }
              throw error;
            }
            state = { encoder };
            return {
              modelId: model.id,
              capabilities: {
                kind: "embedding", contract: EMBEDDING_CONTRACT, ops: ["embed"], model: { id: model.id, revision: model.revision }, dimension: model.dimension, dtype: "float32",
                normalized: model.normalized, tasks: Object.keys(model.tasks), limits: { ...model.limits }, threads
              }
            };
          });
          loading = { controller, done };
          try { return await done; } finally { loading = undefined; }
        },

        async invoke(operation, req, signal, emit) {
          if (operation !== "embed") throw new EmbeddingError("embed-request-invalid", "unknown-operation", `The embedding engine answers only embed, not ${String(operation)}.`);
          if (!state) throw new EmbeddingError("embed-request-invalid", "not-loaded", "The embedding engine is not loaded.");
          if (active) throw new EmbeddingError("embed-busy", "busy", "An embedding is already running; wait for its terminal event.");
          const { texts, task } = validateEmbedRequest(req, model);
          signal?.throwIfAborted();
          const { encoder } = state;
          const controller = new AbortController();
          const abort = () => controller.abort(signal.reason);
          signal?.addEventListener("abort", abort, { once: true });
          const done = Promise.resolve().then(async () => {
            const prompt = model.tasks[task];
            const start = performance.now();
            let batches = 0, truncatedCount = 0;
            for (let offset = 0; offset < texts.length; offset += model.limits.maxBatch) {
              controller.signal.throwIfAborted();
              const slice = texts.slice(offset, offset + model.limits.maxBatch);
              const returned = await encoder.encode(slice.map((t) => prompt + t), { task, signal: controller.signal });
              controller.signal.throwIfAborted();
              const { flat, truncated } = batchFromEncoder(returned, { count: slice.length, dimension: model.dimension, normalized: model.normalized });
              emit({ offset, count: slice.length, dimension: model.dimension, vectors: flat, truncated: truncated.map((i) => offset + i) }, [flat.buffer]);
              batches++; truncatedCount += truncated.length;
            }
            return { contract: EMBEDDING_CONTRACT, model: { id: model.id, revision: model.revision }, task, count: texts.length, dimension: model.dimension, normalized: model.normalized, batches, truncated: truncatedCount, embedMs: performance.now() - start };
          });
          active = { controller, done };
          try { return await done; } finally { active = undefined; signal?.removeEventListener("abort", abort); }
        },

        async unload() {
          const pending = loading, running = active;
          pending?.controller.abort();
          running?.controller.abort();
          await pending?.done.catch(() => {});
          await running?.done.catch(() => {});
          const loaded = state;
          state = undefined;
          await loaded?.encoder.release();
        }
      };
    }
  });
}

const ADVICE = {
  "embed-request-invalid": "The request was refused before any work was done, and nothing was changed. Fix the request and ask again.",
  "embed-busy": "Another embedding is still running on this engine. Wait for it to finish, then ask again.",
  "embed-output-invalid": "The encoder returned vectors that break the embedding contract, so this request failed as a whole: discard any parts it streamed. Nothing was retried. Reload the model and ask again.",
  "embed-pin-mismatch": "A model file stored in this browser does not match what was downloaded (an interrupted download, or the browser's storage changed). Open Settings > Models and press Repair: it removes only the bad files and fetches them again.",
  "embed-config-invalid": "This embedding model or its settings are not supported by this version of the engine. Nothing was loaded."
};
const CLASS_OF = {
  "embed-request-invalid": { cls: "invalid-request", code: "embed-request-invalid", providerFault: false },
  "embed-busy": { cls: "invalid-request", code: "embed-busy", providerFault: false },
  "embed-output-invalid": { cls: "output-invalid", code: "embed-output-invalid", providerFault: true },
  "embed-pin-mismatch": { cls: "load-failed", code: "cache-corrupt", providerFault: false },
  "embed-config-invalid": { cls: "unsupported", code: "embed-config-invalid", providerFault: false }
};
/**
 * The classification hook for the Worker that hosts this engine: startHostWorker(registry, { hooks: embeddingHooks }) (or createHost({hooks})).
 * Without it the family still works and every failure is still a typed terminal event, but the host classifies by message text alone (a bad request then reads as a runtime fault).
 */
export const embeddingHooks = Object.freeze({
  classifyError(err, _context, base) {
    if (err?.name !== "EmbeddingError") return undefined;
    const row = CLASS_OF[err.code];
    if (!row) return undefined;
    return { class: row.cls, code: row.code, reason: err.reason ?? base?.reason, providerFault: row.providerFault, recoverable: false, advice: ADVICE[err.code] };
  }
});
