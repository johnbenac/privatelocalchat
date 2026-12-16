// The ONNX Runtime that draws pictures (onnxruntime-web 1.31.1, its WebGPU build), served by this app from chat/vendor/onnxruntime-web/1.31.1/ (not by the model source,
// which holds data only). It is fetched only when a picture is about to be drawn and is not part of the saved copy, so nobody downloads it who does not draw.
//
// Every file is checked against the pins below (the same as PROVENANCE.json beside the files, which tests/picture-runtime.test.mjs compares) before it is used. The .wasm is
// served as two parts (the host refuses files over 25 MiB), joined here and checked whole. The checked bytes are what runs: the two modules are imported from blob addresses
// made of the checked bytes, and the .wasm is handed over as bytes, so nothing is fetched a second time after the check.
export const RUNTIME_VERSION = "onnxruntime-web/1.31.1";
export const RUNTIME_BASE = new URL("../vendor/onnxruntime-web/1.31.1/", import.meta.url);

export const RUNTIME_PINS = Object.freeze({
  main: Object.freeze({ name: "ort.webgpu.min.mjs", bytes: 70742, sha256: "329cd956772397a1aedd668e911195d39afefb182f6fc14aafa4f08ac8d8f379" }),
  glue: Object.freeze({ name: "ort-wasm-simd-threaded.asyncify.mjs", bytes: 53457, sha256: "59cf781530e1a16df2a291d78798e3ec1152467edaec402d6f9599d85047c302" }),
  wasm: Object.freeze({ name: "ort-wasm-simd-threaded.asyncify.wasm", bytes: 28747738, sha256: "ca319e9539cd0f1e291cf56074760121eaf39650f5dbf84b6e52c07f4b2944ec" }),
  wasmParts: Object.freeze([
    Object.freeze({ name: "ort-wasm-simd-threaded.asyncify.wasm.part-1", bytes: 16777216, sha256: "273f77c856c0eae1945c74e67aa0a655cf96eaa9665f05c3e33d9b4a6930bfd3" }),
    Object.freeze({ name: "ort-wasm-simd-threaded.asyncify.wasm.part-2", bytes: 11970522, sha256: "26d616bf5474508679753aef352929a74a42209b3ff179487d952f0ae58017a2" }),
  ]),
});

const refused = (message) => Object.assign(new Error(message), { name: "RuntimeError", code: "runtime-invalid" });

/** Fetch one pinned file of the runtime and check its size and SHA-256. */
async function readPinned(pin, { base, fetchImpl, sha256Hex, signal }) {
  const response = await fetchImpl(new URL(pin.name, base).href, { signal, redirect: "error", credentials: "omit" });
  if (!response.ok) throw refused(`The drawing runtime file ${pin.name} could not be fetched (HTTP ${response.status}).`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== pin.bytes) throw refused(`The drawing runtime file ${pin.name} has ${bytes.length} bytes, not ${pin.bytes}.`);
  if (await sha256Hex(bytes) !== pin.sha256) throw refused(`The drawing runtime file ${pin.name} is not the pinned file.`);
  return bytes;
}

/** The checked bytes of the runtime: { main, glue, wasm }. Exported for tests; `loadPictureRuntime` is what the worker calls. */
export async function readPictureRuntime({ base = RUNTIME_BASE, fetchImpl = (...a) => globalThis.fetch(...a), sha256Hex, signal, pins = RUNTIME_PINS } = {}) {
  if (typeof sha256Hex !== "function") throw new TypeError("readPictureRuntime needs sha256Hex");
  const opts = { base, fetchImpl, sha256Hex, signal };
  const main = await readPinned(pins.main, opts);
  const glue = await readPinned(pins.glue, opts);
  const wasm = new Uint8Array(pins.wasm.bytes);
  let offset = 0;
  for (const part of pins.wasmParts) {
    signal?.throwIfAborted();
    const chunk = await readPinned(part, opts);
    if (offset + chunk.length > wasm.length) throw refused("The parts of the drawing runtime are longer than the whole.");
    wasm.set(chunk, offset); offset += chunk.length;
  }
  if (offset !== wasm.length || await sha256Hex(wasm) !== pins.wasm.sha256) throw refused("The joined drawing runtime is not the pinned file.");
  return { main, glue, wasm };
}

/** The `ort` module, ready for the WebGPU engine: one thread, no proxy worker, the checked .wasm handed over as bytes. */
export async function loadPictureRuntime({ sha256Hex, signal, fetchImpl, base } = {}) {
  const { main, glue, wasm } = await readPictureRuntime({ sha256Hex, signal, fetchImpl, base });
  const url = (bytes) => URL.createObjectURL(new Blob([bytes], { type: "text/javascript" }));
  const ort = await import(url(main));
  ort.env.wasm.wasmPaths = { mjs: url(glue) };
  ort.env.wasm.wasmBinary = wasm;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  return ort;
}
