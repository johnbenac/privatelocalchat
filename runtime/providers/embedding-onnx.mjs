// SPDX-License-Identifier: AGPL-3.0-only
// The real encoder of the embedding family (T910): a BERT-style sentence encoder run by the page's ONE shared ONNX Runtime Web instance. registerEmbedding (embedding-engine.mjs) takes
// this factory as `createEncoder`; it builds the tokenizer and the session from bytes the engine has ALREADY checked against the manifest, so nothing here fetches or trusts a file.
//
//   const createEncoder = createOnnxEncoder({ loadOrt })      // loadOrt({signal, threads}) -> the shared ort namespace (the consumer's loader, T1068's ort-share.mjs)
//   registerEmbedding(registry, { manifest, readVerified, sha256, createEncoder })
//
// The graph's `sentence_embedding` output is read; when the model is wider than the manifest's dimension (MongoDB/mdbr-leaf-ir gives 768 and declares 256, the Matryoshka cut) the first
// `dimension` numbers are kept and renormalised. A graph narrower than the declared dimension is refused at load. Each text is run alone, unpadded: a padded batch moved the vectors of this quantised graph by about 0.2%, and a text's vector must not depend on its batch.
import { EmbeddingError } from "./embedding-core.mjs";
import { createWordPiece } from "./embedding-wordpiece.mjs";

const SESSION_OPTIONS = Object.freeze({ executionProviders: ["wasm"] });
const failed = (reason, message) => new EmbeddingError("embed-config-invalid", reason, message);
const text = (bytes) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const baseName = (name) => name.slice(name.lastIndexOf("/") + 1);

// ONNX Runtime Web runs the graph on this thread and resolves in a microtask, so a loop of runs would never let the host read an abort message. Between texts the encoder hands the thread back
// with a real task boundary: scheduler.yield() where the browser has it, setImmediate in Node (a MessagePort ping-pong is drained in one go there and starves timers and the abort message), and
// a MessageChannel round trip elsewhere (no timer: a nested timer is clamped to 4 ms, which is as long as a short text takes).
function makeYield() {
  if (typeof globalThis.scheduler?.yield === "function") return { turn: () => globalThis.scheduler.yield(), close() {} };
  if (typeof globalThis.setImmediate === "function") return { turn: () => new Promise((resolve) => globalThis.setImmediate(resolve)), close() {} };
  const { port1, port2 } = new MessageChannel();
  // the listener exists only while a turn is pending, so an encoder nobody released can never keep a Worker's event loop alive
  return {
    turn: () => new Promise((resolve) => { port1.onmessage = () => { port1.onmessage = null; resolve(); }; port2.postMessage(0); }),
    close: () => { port1.onmessage = null; port1.close(); port2.close(); }
  };
}

export function createOnnxEncoder({ loadOrt, outputName = "sentence_embedding", sessionOptions = SESSION_OPTIONS } = {}) {
  if (typeof loadOrt !== "function") throw new TypeError("createOnnxEncoder needs the shared ONNX loader (loadOrt).");
  return async function createEncoder({ files, model, signal, threads }) {
    const need = (role) => { const f = files.get(role); if (!f) throw failed("role-missing", `The encoder needs the ${role} file.`); return f; };
    let tokenizer;
    try {
      const config = JSON.parse(text(need("config").bytes));
      tokenizer = createWordPiece(JSON.parse(text(need("tokenizer").bytes)), files.has("tokenizer-config") ? JSON.parse(text(files.get("tokenizer-config").bytes)) : null);
      if (!Number.isInteger(config.max_position_embeddings) || tokenizer.maxLength > config.max_position_embeddings) throw failed("tokenizer-unsupported", "The tokenizer is longer than the model can read.");
    } catch (error) {
      if (error instanceof EmbeddingError) throw error;
      throw failed("tokenizer-unsupported", "The tokenizer or model config could not be read.");
    }
    signal.throwIfAborted();
    const ort = await loadOrt({ signal, threads });
    signal.throwIfAborted();
    const data = files.get("model-data");
    const options = { ...sessionOptions, ...(data ? { externalData: [{ path: baseName(data.file.name), data: data.bytes }] } : {}) };
    const graph = need("model").bytes;
    let session;
    try { session = await ort.InferenceSession.create(graph, options); }
    catch { throw failed("encoder-load-failed", "The embedding graph could not be loaded."); }
    let released = false;
    const hostTurn = makeYield();
    const release = async () => { if (!released) { released = true; hostTurn.close(); await session.release(); } };
    try {
      for (const name of ["input_ids", "attention_mask"]) if (!session.inputNames.includes(name)) throw failed("encoder-load-failed", `The graph has no ${name} input.`);
      if (!session.outputNames.includes(outputName)) throw failed("encoder-load-failed", `The graph has no ${outputName} output.`);
      signal.throwIfAborted();
    } catch (error) { await release().catch(() => {}); throw error; }
    const wantsTypes = session.inputNames.includes("token_type_ids");
    const dimension = model.dimension;

    return {
      dimension,
      async encode(texts, { signal: s } = {}) {
        if (released) throw failed("encoder-load-failed", "The encoder was released.");
        const flat = new Float32Array(texts.length * dimension), truncated = [];
        // One run per text, never padded: the quantised graph's pooled output moves by about 0.2% when a text is padded to a longer neighbour, and a vector must not depend on its batch.
        for (let row = 0; row < texts.length; row++) {
          if (row > 0) await hostTurn.turn();
          s?.throwIfAborted();
          const { ids, truncated: cut } = tokenizer.tokenize(texts[row]);
          truncated.push(cut);
          const shape = [1, ids.length];
          const feeds = {
            input_ids: new ort.Tensor("int64", BigInt64Array.from(ids, BigInt), shape),
            attention_mask: new ort.Tensor("int64", new BigInt64Array(ids.length).fill(1n), shape)
          };
          if (wantsTypes) feeds.token_type_ids = new ort.Tensor("int64", new BigInt64Array(ids.length), shape);
          let outputs;
          try { outputs = await session.run(feeds, [outputName]); }
          finally { for (const tensor of Object.values(feeds)) tensor.dispose?.(); }
          try {
            s?.throwIfAborted();
            const out = outputs[outputName];
            if (out.dims.length !== 2 || out.dims[0] !== 1 || out.dims[1] < dimension) throw new EmbeddingError("embed-output-invalid", "shape-invalid", `The graph's ${outputName} has shape [${out.dims.join(", ")}]; expected [1, at least ${dimension}].`);
            const to = row * dimension;
            let sum = 0;
            for (let i = 0; i < dimension; i++) { const v = out.data[i]; flat[to + i] = v; sum += v * v; }
            if (out.dims[1] !== dimension && sum > 0) { const scale = 1 / Math.sqrt(sum); for (let i = 0; i < dimension; i++) flat[to + i] *= scale; }
          } finally { outputs[outputName]?.dispose?.(); }
        }
        return { vectors: flat, truncated };
      },
      release
    };
  };
}
