// The drawing runtime and engine (chat/pictures/picture-runtime.mjs, picture-worker.mjs, picture-engine.mjs): the pins agree with PROVENANCE.json and with the files that ship,
// a file that is not the pinned one is refused before it is used, the verified reader checks the model files, and the engine's start-up refusals are said in plain words.
// A real drawing on a graphics card is not tested here (docs/IMAGE-GENERATION-PLAN.md records the device runs).
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { RUNTIME_PINS, readPictureRuntime } from "../chat/pictures/picture-runtime.mjs";
import { createVerifiedReader } from "../chat/pictures/picture-worker.mjs";
import { explainEngineError, openPictureEngine, ENGINE_CONFIG, VAE_TILE_SIZE } from "../chat/pictures/picture-engine.mjs";
import { tinySdManifest } from "../chat/models/image-manifest.mjs";
import { setIdOf } from "../runtime/providers/file-set-installer.mjs";

const DIR = new URL("../chat/vendor/onnxruntime-web/1.31.1/", import.meta.url);
const sha = async (bytes) => createHash("sha256").update(bytes).digest("hex");

test("the runtime pins are the ones PROVENANCE.json records, and the shipped files match them", async () => {
  const prov = JSON.parse(await readFile(new URL("PROVENANCE.json", DIR), "utf8"));
  const byName = new Map(prov.files.map((f) => [f.name, f]));
  for (const pin of [RUNTIME_PINS.main, RUNTIME_PINS.glue, RUNTIME_PINS.wasm]) assert.deepEqual({ ...pin }, byName.get(pin.name), pin.name);
  assert.deepEqual(RUNTIME_PINS.wasmParts.map((p) => ({ ...p })), prov.wasmDeliveryParts);
  assert.equal(prov.version, "1.31.1");
  for (const pin of [RUNTIME_PINS.main, RUNTIME_PINS.glue, ...RUNTIME_PINS.wasmParts, byName.get("LICENSE")]) {
    const bytes = await readFile(new URL(pin.name, DIR));
    assert.equal(bytes.length, pin.bytes, pin.name);
    assert.equal(await sha(bytes), pin.sha256, pin.name);
  }
  const parts = await Promise.all(RUNTIME_PINS.wasmParts.map((p) => readFile(new URL(p.name, DIR))));
  for (const p of parts) assert.ok(p.length <= 25 * 1024 * 1024, "each part fits the host's per-file limit");
  assert.equal(await sha(Buffer.concat(parts)), RUNTIME_PINS.wasm.sha256, "the parts join to the pinned .wasm");
});

const serve = (overrides = {}) => async (url) => {
  const name = decodeURIComponent(new URL(url).pathname.split("/").pop());
  if (overrides[name] === 404) return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
  let bytes = new Uint8Array(await readFile(new URL(name, DIR)));
  if (overrides[name]) bytes = overrides[name](bytes);
  return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
};

test("the runtime is read, checked and joined; anything else is refused before it is used", async () => {
  const base = "https://app.example/chat/vendor/onnxruntime-web/1.31.1/";
  const ok = await readPictureRuntime({ base, fetchImpl: serve(), sha256Hex: sha });
  assert.equal(ok.wasm.length, RUNTIME_PINS.wasm.bytes);
  assert.equal(await sha(ok.wasm), RUNTIME_PINS.wasm.sha256);
  assert.equal(await sha(ok.main), RUNTIME_PINS.main.sha256);
  const flip = (b) => { const c = Uint8Array.from(b); c[100] ^= 1; return c; };
  for (const [name, change] of [["ort.webgpu.min.mjs", flip], ["ort-wasm-simd-threaded.asyncify.wasm.part-2", flip], ["ort-wasm-simd-threaded.asyncify.mjs", (b) => b.subarray(1)], ["ort-wasm-simd-threaded.asyncify.wasm.part-1", 404]]) {
    await assert.rejects(readPictureRuntime({ base, fetchImpl: serve({ [name]: change }), sha256Hex: sha }), (e) => e.code === "runtime-invalid" && e.message.includes(name), name);
  }
  // the requests go to the app's own folder, never follow a redirect and carry no credentials
  const seen = [];
  await readPictureRuntime({ base, sha256Hex: sha, fetchImpl: async (url, init) => { seen.push([url, init.redirect, init.credentials]); return serve()(url); } });
  assert.ok(seen.every(([url, redirect, credentials]) => url.startsWith(base) && redirect === "error" && credentials === "omit"), JSON.stringify(seen));
  const stop = new AbortController(); stop.abort();
  await assert.rejects(readPictureRuntime({ base, fetchImpl: serve(), sha256Hex: sha, signal: stop.signal }));
});

test("the verified reader checks every whole file, and leaves a part of a joined file to the join's check", async () => {
  const manifest = tinySdManifest();
  const setId = setIdOf(manifest);
  const [whole, part] = [manifest.descriptor.artifacts.find((a) => !manifest.view.joins[0].parts.includes(a.name)), manifest.descriptor.artifacts.find((a) => a.name === manifest.view.joins[0].parts[0])];
  const store = new Map();
  const files = { async read(id, name) { assert.equal(id, setId); return store.get(name) || null; } };
  let digested = [];
  const read = createVerifiedReader({ files, manifest, digest: async (b) => { digested.push(b.length); return b.length === whole.bytes && b[0] === 7 ? whole.sha256 : "0".repeat(64); } });
  await assert.rejects(read(whole), (e) => e.code === "cache-corrupt" && /not on this device/.test(e.message));
  store.set(whole.name, new Uint8Array(whole.bytes - 1));
  await assert.rejects(read(whole), (e) => e.code === "cache-corrupt" && /size mismatch/.test(e.message));
  store.set(whole.name, new Uint8Array(whole.bytes));
  await assert.rejects(read(whole), (e) => e.code === "cache-corrupt" && /checksum mismatch/.test(e.message));
  const good = new Uint8Array(whole.bytes); good[0] = 7; store.set(whole.name, good);
  assert.equal(await read(whole), good);
  digested = [];
  const fakePart = { ...part, bytes: 16 };   // the real part is hundreds of MB; the size check is what matters
  store.set(part.name, new Uint8Array(16));
  assert.equal((await read(fakePart)).length, 16);
  assert.deepEqual(digested, [], "a part is not hashed on its own (the adapter hashes the joined file)");
});

class FakeWorker extends EventTarget {
  constructor(answer) { super(); this.answer = answer; this.posted = []; this.terminated = false; }
  postMessage(m) { this.posted.push(m); if (m?.type === "init" && this.answer) queueMicrotask(() => this.dispatchEvent(Object.assign(new Event("message"), { data: this.answer }))); }
  terminate() { this.terminated = true; }
}

test("the engine says plainly why it could not start, and stops its worker", async () => {
  for (const code of ["no-webgpu", "no-shader-f16", "not-downloaded", "init-failed"]) {
    const w = new FakeWorker({ type: "init-refused", code });
    await assert.rejects(openPictureEngine({ workerFactory: () => w, startupMs: 2000 }), (e) => e.code === code);
    assert.ok(w.terminated, code + ": the worker is stopped");
    assert.deepEqual(w.posted[0], { type: "init" });
  }
  const silent = new FakeWorker(null);
  await assert.rejects(openPictureEngine({ workerFactory: () => silent, startupMs: 30 }), (e) => e.code === "startup-timeout");
  assert.ok(silent.terminated);
  const stop = new AbortController(); stop.abort();
  await assert.rejects(openPictureEngine({ workerFactory: () => new FakeWorker(null), signal: stop.signal }));
  assert.equal(explainEngineError({ code: "no-webgpu" }), "On-device images are not available in this browser.");
  assert.equal(explainEngineError({ code: "not-downloaded" }), "The model is not on this device yet. Download the model while you are online.");
  assert.equal(explainEngineError({ name: "AbortError" }), "Stopped. Nothing was kept.");
  assert.equal(explainEngineError(new Error("x")), "The picture could not be drawn. Try again.");
  for (const code of ["no-webgpu", "no-shader-f16", "not-downloaded", "cache-corrupt", "runtime-invalid", "startup-timeout", "invoke-aborted", "other"]) {
    assert.doesNotMatch(explainEngineError({ code }), /WebGPU|generate|render|open source|free/i, code);
  }
  assert.deepEqual({ ...ENGINE_CONFIG }, { stagedSessions: true, reportStages: true });
  assert.equal(VAE_TILE_SIZE, 32);
});
