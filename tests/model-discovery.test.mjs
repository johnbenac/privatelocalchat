// Run-time model discovery (docs/MODEL-DISCOVERY.md): the pure reader (chat/models/discovery.mjs) and the controller (chat/models/discovery-controller.mjs) against a FAKE
// CDN and a fake store. Nothing here adds a model to the app: every model below exists only in the fake catalogue.
import "./helpers/install-app-config.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { sourceRootOf, readCatalogue, readDiscovery, checkManifestBytes, installerManifest, deviceFit, safePath, isExecutableAsset } from "../chat/models/discovery.mjs";
import { createModelDiscovery, DISCOVERY_KEY } from "../chat/models/discovery-controller.mjs";
import { createOpfsFileSetStore, createHttpSource, hasher, sha256Hex } from "../chat/models/image-files.mjs";
import { discoveredRows, stateLine } from "../chat/models/models-view.mjs";
import { buildFakeCdn, discoveryFor } from "./helpers/fake-cdn.mjs";
import { fakeOpfsRoot } from "./helpers/fake-opfs.mjs";
import { buildAppConfig } from "../runtime/providers/app-config.mjs";

const ROOT = "https://fake-cdn.test/";
const sha = (b) => createHash("sha256").update(b).digest("hex");
const memoryStorage = () => { const m = new Map(); return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
function rig({ cdn = buildFakeCdn(), modelRoot = ROOT + "models/", answer = true, storage = memoryStorage(), opfs = fakeOpfsRoot(), fetchImpl, shipped, env } = {}) {
  const asked = [], store = createOpfsFileSetStore({ getRoot: async () => opfs.handle, dirName: "plc-discovered-models" });
  const d = createModelDiscovery({ getRoot: () => modelRoot, fetchImpl: fetchImpl ?? cdn.fetch, storage, files: store, sha256Hex, hasher, createHttpSource, shipped,
    ask: async (t, m, l) => { asked.push({ t, m, l }); return answer; }, env: env ?? (async () => ({ hasFeature: () => true })), online: () => true });
  return { d, cdn, asked, storage, store, opfs };
}
const until = (d, pred, ms = 4000) => new Promise((resolve, reject) => {
  const t = setTimeout(() => { off(); reject(new Error("timed out: " + JSON.stringify(d.snapshot().rows.map((r) => [r.key, r.state, r.error])))); }, ms);
  const off = d.subscribe((s) => { if (pred(s)) { clearTimeout(t); off(); resolve(s); } });
  if (pred(d.snapshot())) { clearTimeout(t); off(); resolve(d.snapshot()); }
});

test("the catalogue root comes from the configured model source, one folder up from models/", () => {
  assert.equal(sourceRootOf("https://cdn.example/models/"), "https://cdn.example/");
  assert.equal(sourceRootOf("https://mirror.example/m/"), "https://mirror.example/m/");
  assert.equal(sourceRootOf("/models/", "http://localhost:1/x"), "http://localhost:1/");
});

test("a good record is offered, with its size, licence id and order", () => {
  const cdn = buildFakeCdn({ models: [{ family: "Zed", revision: "r1", discovery: { order: 20, displayName: "Zed" } }, { family: "Alpha", revision: "r1", discovery: { order: 5, displayName: "Alpha" } }] });
  const { rows } = readCatalogue(cdn.catalogue, { sourceRoot: ROOT });
  assert.deepEqual(rows.map((r) => r.label), ["Alpha", "Zed"]);
  assert.ok(rows.every((r) => r.status === "offered" && r.license === "Apache-2.0" && r.bytes > 0));
});

test("the real fixtures of the live catalogue (SmolLM2-360M) read as offered, and its manifest matches its pin", async () => {
  const entry = JSON.parse(readFileSync(new URL("./fixtures/discovery/smol360-catalog-entry.json", import.meta.url), "utf8"));
  const bytes = new Uint8Array(readFileSync(new URL("./fixtures/discovery/smol360-MANIFEST.json", import.meta.url)));
  const cat = { schema: "aiofourown-cdn-catalog/1", origin: "https://cdn.aiofourown.com", families: [entry] };
  const { rows } = readCatalogue(cat, { sourceRoot: "https://cdn.aiofourown.com/" });
  assert.equal(rows[0].status, "offered");
  const m = await checkManifestBytes(bytes, rows[0], async (b) => sha(b));
  assert.equal(installerManifest(rows[0], m).descriptor.artifacts.length, 4);
  assert.equal(installerManifest(rows[0], m).descriptor.artifacts.find((a) => a.role === "weights").name, "SmolLM2-360M-Instruct-Q4_0.gguf");
});

test("a row without a discovery record is not listed; a row already shipped is hidden", () => {
  const cdn = buildFakeCdn({ models: [{ family: "Plain", revision: "r1", noDiscovery: true }, { family: "Shipped", revision: "r1" }, { family: "New", revision: "r1" }] });
  const { rows } = readCatalogue(cdn.catalogue, { sourceRoot: ROOT, shipped: (dir) => dir === "models/Shipped/r1/" });
  assert.deepEqual(rows.map((r) => r.family), ["New"]);
});

const unavailable = (over, code) => {
  const cdn = buildFakeCdn({ models: [{ family: "M", revision: "r1", discovery: over }] });
  const { rows } = readCatalogue(cdn.catalogue, { sourceRoot: ROOT });
  assert.equal(rows[0].status, "unavailable", JSON.stringify(over)); assert.equal(rows[0].code, code);
};
test("an unknown engine, format, kind, engineConfig key or newer capability is unavailable, never an error", () => {
  unavailable({ engine: "future-engine" }, "engine-unknown");
  unavailable({ format: "safetensors" }, "format-unknown");
  unavailable({ kind: "video" }, "kind");
  unavailable({ engine: "webllm", format: "mlc", engineConfig: { modelId: "x", modelLibrary: "y", contextWindowTokens: 1, maxOutputTokens: 1 } }, "engine-not-offered");
  unavailable({ engineCapabilityVersion: 2 }, "capability-newer");
  unavailable({ engineConfig: { contextWindowTokens: 2048, maxOutputTokens: 256, flashAttention: true } }, "config-key");
  unavailable({ engineConfig: { contextWindowTokens: 2048, maxOutputTokens: 256, sampling: { temperature: 0.2, seed: 1 } } }, "config-key");
  unavailable({ engineConfig: { contextWindowTokens: 2048, maxOutputTokens: 4096 } }, "config-value");
  unavailable({ engineConfig: { contextWindowTokens: 2048, maxOutputTokens: 256, chatTemplate: "{{ raw }}" } }, "config-value");
  unavailable({ engineConfig: { contextWindowTokens: 2048, maxOutputTokens: 256, sampling: { temperature: 9 } } }, "config-value");
  unavailable({ somethingNew: 1 }, "fields");
  unavailable({ entrypoint: "../x.gguf" }, "fields");
  unavailable({ entrypoint: "run.js" }, "path");
  assert.equal(readDiscovery({ ...discoveryFor(), trust: { mode: "signature", manifestSha256: "a".repeat(64) } }).code, "trust");
  assert.equal(readDiscovery(discoveryFor()).code, "trust", "a record with no pin is refused");
  assert.equal(readDiscovery({ schema: "aiofourown-cdn-model-discovery/2" }).code, "schema");
});

test("a catalogue naming another origin, or another schema, is refused whole; a manifest path outside the source is dropped", () => {
  const cdn = buildFakeCdn();
  assert.throws(() => readCatalogue({ ...cdn.catalogue, origin: "https://evil.test" }, { sourceRoot: ROOT }), { code: "catalogue" });
  assert.throws(() => readCatalogue({ ...cdn.catalogue, schema: "x/9" }, { sourceRoot: ROOT }), { code: "catalogue" });
  const away = { ...cdn.catalogue, families: [{ ...cdn.catalogue.families[0], manifest: "https://evil.test/MANIFEST.json" }, { ...cdn.catalogue.families[0], manifest: "../MANIFEST.json" }] };
  assert.deepEqual(readCatalogue(away, { sourceRoot: ROOT }).rows, []);
  assert.ok(!safePath("a/../b") && !safePath("/abs") && !safePath("c:x") && !safePath("a\\b") && safePath("a/b-c_d.1.gguf"));
  assert.ok(isExecutableAsset("x.wasm") && isExecutableAsset("a.json", "text/javascript") && !isExecutableAsset("m.gguf", "application/octet-stream"));
});

test("a manifest is checked against its pin BEFORE it is parsed; a mismatch, a wrong total, an executable and a missing licence are refused", async () => {
  const cdn = buildFakeCdn(), row = readCatalogue(cdn.catalogue, { sourceRoot: ROOT }).rows[0], bytes = cdn.urls.get(ROOT + row.manifest);
  assert.ok((await checkManifestBytes(bytes, row, async (b) => sha(b))).files.length === 2);
  let parsed = false; const orig = JSON.parse; JSON.parse = (...a) => { parsed = true; return orig(...a); };
  try { await assert.rejects(checkManifestBytes(new TextEncoder().encode("{}"), row, async (b) => sha(b)), { code: "manifest-sha256" }); } finally { JSON.parse = orig; }
  assert.equal(parsed, false, "nothing was parsed before the digest matched");
  const withFile = (extra) => { const m = JSON.parse(new TextDecoder().decode(bytes)); extra(m); const b = new TextEncoder().encode(JSON.stringify(m)); return [b, { ...row, fileCount: m.files.length, discovery: { ...row.discovery, manifestSha256: sha(b) } }]; };
  const run = (extra) => { const [b, r] = withFile(extra); return checkManifestBytes(b, r, async (x) => sha(x)); };
  await assert.rejects(run((m) => { m.files[1].bytes += 1; }), { code: "manifest-total" });
  await assert.rejects(run((m) => { m.files.push({ path: "run.js", bytes: 5, sha256: "b".repeat(64), type: "text/javascript" }); }), { code: "manifest-executable" });
  await assert.rejects(run((m) => { m.files = m.files.filter((f) => f.path !== "LICENSE.txt"); }), { code: "manifest-files" });
  await assert.rejects(run((m) => { m.family = "Other"; }), { code: "manifest-identity" });
});

test("device fit is advice in plain words; a missing browser feature is the one hard stop", () => {
  const cdn = buildFakeCdn({ models: [{ family: "M", revision: "r1", discovery: { deviceFit: { minimumStorageBytes: 300e6, requiredFeatures: ["wasm-simd"], referenceDeviceMemoryBytes: 3.4e9, basis: { device: "Galaxy S8+", evidenceSha256: "c".repeat(64) } } } }] });
  const row = readCatalogue(cdn.catalogue, { sourceRoot: ROOT }).rows[0];
  const fit = deviceFit(row, { hasFeature: () => true, storageFreeBytes: 100e6, deviceMemoryGB: 2 });
  assert.equal(fit.missing.length, 0); assert.match(fit.lines.join(" "), /Galaxy S8\+.*not a minimum/); assert.match(fit.lines.join(" "), /may not be enough/); assert.match(fit.lines.join(" "), /less than the device/);
  assert.deepEqual(deviceFit(row, { hasFeature: () => false }).missing, ["wasm-simd"]);
  assert.deepEqual(deviceFit(row, {}).missing.length === 1 || deviceFit(row, {}).missing.length === 0, true);
});

test("opt in: nothing is requested before it; then the catalogue and the manifest are read from the configured source only, and the list is saved", async () => {
  const r = rig(); await r.d.init();
  assert.equal(r.d.snapshot().optIn, false); assert.deepEqual(r.cdn.requests, []);
  const snap = await r.d.optIn();
  assert.equal(snap.status, "ready"); assert.equal(snap.rows.length, 1); assert.equal(snap.rows[0].state, "none");
  assert.deepEqual(r.cdn.requests, [ROOT + "catalog.json", ROOT + "models/Test-Model-1M/r1/MANIFEST.json"]);
  assert.ok(r.cdn.requests.every((u) => u.startsWith(ROOT)));
  assert.ok(r.storage.getItem(DISCOVERY_KEY));
  const [vm] = discoveredRows(snap);
  assert.equal(vm.state, "none"); assert.match(stateLine(vm), /^Not downloaded \(/);
});

test("download asks first with size, fit and the whole licence; verifies every file; shows downloaded; remove frees it", async () => {
  const r = rig(); await r.d.init(); await r.d.optIn();
  const key = r.d.snapshot().rows[0].key;
  const declined = rig({ answer: false }); await declined.d.init(); await declined.d.optIn();
  assert.deepEqual(await declined.d.download(declined.d.snapshot().rows[0].key), { started: false, reason: "declined" });
  assert.ok(!declined.cdn.requests.some((u) => u.endsWith(".gguf")), "declining downloads no model file");
  assert.deepEqual(await r.d.download(key), { started: true });
  assert.match(r.asked[0].m, /Test licence\./); assert.match(r.asked[0].m, /Apache-2\.0/); assert.match(r.asked[0].m, /not sent anywhere/);
  const done = await until(r.d, (s) => s.rows[0].installed);
  assert.equal(done.rows[0].state, "downloaded");
  assert.equal(done.rows[0].bytesOnDevice, done.rows[0].sizeBytes, "every file is on the device");
  const freed = await r.d.remove(key);
  assert.ok(freed.freedBytes > 0); assert.equal(r.d.snapshot().rows[0].state, "none");
});

test("a file with the wrong bytes is refused and not kept", async () => {
  const cdn = buildFakeCdn({ models: [{ family: "Liar", revision: "r1", lie: { "test-model.gguf": new Uint8Array(4000).fill(7) } }] });
  const r = rig({ cdn }); await r.d.init(); await r.d.optIn();
  await r.d.download(r.d.snapshot().rows[0].key);
  const s = await until(r.d, (x) => x.rows[0].state === "failed");
  assert.match(s.rows[0].error, /checksum|mismatch/i); assert.equal(s.rows[0].installed, false);
});

test("a manifest that does not match its pin makes only that row unavailable", async () => {
  const cdn = buildFakeCdn({ models: [{ family: "Bad", revision: "r1", tamperManifest: true, discovery: { order: 1 } }, { family: "Good", revision: "r1", discovery: { order: 2 } }] });
  const r = rig({ cdn }); await r.d.init(); const s = await r.d.optIn();
  assert.deepEqual(s.rows.map((x) => [x.family, x.state, x.code]), [["Bad", "unavailable", "manifest-sha256"], ["Good", "none", null]]);
  assert.equal(await r.d.download(s.rows[0].key).then((x) => x.reason), "unavailable");
});

test("a redirect away from the source refuses the list; the app never follows it", async () => {
  const cdn = buildFakeCdn(); let seen;
  const r = rig({ cdn, fetchImpl: async (url, init) => { seen = init; const res = await cdn.fetch(url, init); return Object.defineProperty(res, "redirected", { value: true }); } });
  await r.d.init(); const s = await r.d.optIn();
  assert.equal(seen.redirect, "error"); assert.equal(seen.credentials, "omit");
  assert.equal(s.status, "error"); assert.equal(s.rows.length, 0); assert.match(s.message, /somewhere else/);
});

test("a catalogue that names another origin is refused", async () => {
  const cdn = buildFakeCdn(); cdn.setCatalogue({ ...cdn.catalogue, origin: "https://evil.test" });
  const r = rig({ cdn }); await r.d.init(); const s = await r.d.optIn();
  assert.equal(s.status, "error"); assert.equal(s.rows.length, 0);
});

test("offline: the saved list is shown with a stale note; with no saved list there is a plain message and no error", async () => {
  const r = rig(); await r.d.init(); await r.d.optIn();
  const offline = async () => { throw new TypeError("Failed to fetch"); };
  const again = rig({ storage: r.storage, opfs: r.opfs, cdn: r.cdn, fetchImpl: offline });
  await again.d.init(); assert.equal(again.d.snapshot().rows.length, 1, "the saved list is there before any request");
  const s = await again.d.refresh();
  assert.equal(s.status, "offline"); assert.equal(s.stale, true); assert.equal(s.rows.length, 1); assert.match(s.message, /saved earlier/);
  const fresh = rig({ fetchImpl: offline }); await fresh.d.init(); const f = await fresh.d.optIn();
  assert.equal(f.status, "offline"); assert.equal(f.rows.length, 0); assert.match(f.message, /needs a connection/);
});

test("a saved list for another model source is not trusted; opt-out forgets it", async () => {
  const r = rig(); await r.d.init(); await r.d.optIn();
  const other = rig({ storage: r.storage, modelRoot: "https://other.test/models/" }); await other.d.init();
  assert.equal(other.d.snapshot().rows.length, 0);
  await r.d.optOut(); assert.equal(r.storage.getItem(DISCOVERY_KEY), null); assert.equal(r.d.snapshot().optIn, false);
});

test("a saved list written by a newer format is left alone and unread", async () => {
  const storage = memoryStorage(); storage.setItem(DISCOVERY_KEY, JSON.stringify({ format: 2, optIn: true }));
  const r = rig({ storage }); await r.d.init();
  assert.equal(r.d.snapshot().optIn, false); assert.equal(JSON.parse(storage.getItem(DISCOVERY_KEY)).format, 2);
});

test("the shipped configuration's model source gives the real catalogue address, and an operator's gives theirs", () => {
  const defaults = JSON.parse(readFileSync(new URL("../app-config.json", import.meta.url), "utf8"));
  assert.equal(sourceRootOf(buildAppConfig(defaults).modelSources[0].base) + "catalog.json", "https://cdn.aiofourown.com/catalog.json");
  assert.equal(sourceRootOf(buildAppConfig(defaults, { modelSources: [{ id: "mine", label: "Mine", base: "https://m.example/x/" }] }).modelSources[0].base), "https://m.example/x/");
});

test("discovery names no host and no model: no origin in the sources, no pin from the fixtures", () => {
  for (const f of ["../chat/models/discovery.mjs", "../chat/models/discovery-controller.mjs"]) {
    const t = readFileSync(new URL(f, import.meta.url), "utf8");
    assert.ok(!/https?:\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(t.replace(/^\s*\/\/.*$/gm, "")), f + " names a host");
    assert.ok(!/SmolLM2|Granite|c3608933|a864f823/.test(t), f + " names a model");
  }
});
