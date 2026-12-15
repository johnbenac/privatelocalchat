// Loading a discovered language model (docs/MODEL-DISCOVERY.md, "Loading"): a model published on the CDN with a verified file set becomes a tier of the RUNNING model host
// (model-runtime 1.17.0 host.addTier), whose load config reads the very files the page kept, with no per-model change in this repository. Fake CDN, fake private storage, the REAL
// model host (no worker: the engine itself is the browser test's stub), and a chat engine that records what the page asked of it.
import "./helpers/install-app-config.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createModelDiscovery } from "../chat/models/discovery-controller.mjs";
import { readCatalogue, checkManifestBytes, languageEntry, tierKeyFor, isDiscoveredTier } from "../chat/models/discovery.mjs";
import { createOpfsFileSetStore, createHttpSource, hasher, sha256Hex, setFolderOf } from "../chat/models/image-files.mjs";
import { discoveredRows, languageRows } from "../chat/models/models-view.mjs";
import { createModelHost } from "../runtime/providers/model-host.mjs";
import { legacyCatalog } from "../runtime/providers/catalog.mjs";
import { withDeriveEntry } from "../chat/models/discovered-catalog.mjs";
import { buildFakeCdn } from "./helpers/fake-cdn.mjs";
import { fakeOpfsRoot } from "./helpers/fake-opfs.mjs";

const ROOT = "https://fake-cdn.test/", DIR = "plc-discovered-models";
const sha = (b) => createHash("sha256").update(b).digest("hex");
const GPU = { webgpu: { available: true, shaderF16: true }, wasm: { available: true, simd: true }, deviceMemoryGB: 8 };
const memoryStorage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
const until = (d, pred, ms = 4000) => new Promise((resolve, reject) => {
  const t = setTimeout(() => { off(); reject(new Error("timed out")); }, ms);
  const off = d.subscribe((s) => { if (pred(s)) { clearTimeout(t); off(); resolve(s); } });
  if (pred(d.snapshot())) { clearTimeout(t); off(); resolve(d.snapshot()); }
});

async function rig(models) {
  const cdn = buildFakeCdn({ models }), opfs = fakeOpfsRoot();
  const files = createOpfsFileSetStore({ getRoot: async () => opfs.handle, dirName: DIR });
  const host = createModelHost({ catalog: withDeriveEntry(legacyCatalog()), envProbe: async () => GPU, userAgent: () => "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0", settings: null, createWorker: () => { throw new Error("no worker"); } });
  await host.init().catch(() => {});
  const calls = [], listeners = new Set();
  let loaded = null, selected = null; // selecting and loading go through a worker, which the browser test covers
  const chat = {
    add: async (entry) => { calls.push(["add", entry.key]); if (host.getState().tiers[entry.key]) return { existing: true }; return host.addTier(entry); },
    use: async (tier) => { calls.push(["use", tier]); selected = tier; loaded = tier; listeners.forEach((f) => f()); },
    unload: async (tier) => { if (loaded === tier) { calls.push(["unload", tier]); loaded = null; listeners.forEach((f) => f()); } },
    state: () => ({ selected, loaded, loading: null, error: null }),
    subscribe: (f) => { listeners.add(f); return () => listeners.delete(f); },
  };
  const d = createModelDiscovery({ getRoot: () => ROOT + "models/", fetchImpl: cdn.fetch, storage: memoryStorage(), files, sha256Hex, hasher, createHttpSource, chat, directoryOf: (setId) => [DIR, setFolderOf(setId)],
    ask: async () => true, env: async () => ({ hasFeature: () => true }), online: () => true });
  return { cdn, d, host, calls, chat, files, opfs };
}

test("a downloaded model becomes a tier of the running host whose engine config reads the verified files", async () => {
  const { d, host, calls, opfs } = await rig([{ family: "Test-Model-1M", revision: "r1" }]);
  await d.init(); await d.optIn();
  const key = d.snapshot().rows[0].key;
  assert.equal(d.snapshot().rows[0].canUse, false, "nothing to use before it is downloaded");
  assert.deepEqual(await d.use(key), { started: false, reason: "not-downloaded" });
  await d.download(key);
  const s = await until(d, (x) => x.rows[0].installed && !x.rows[0].busy);
  assert.equal(s.rows[0].canUse, true);
  const before = Object.keys(host.getState().tiers);
  const r = await d.use(key);
  assert.equal(r.started, true, JSON.stringify(r));
  const tier = r.tier;
  assert.equal(tier, tierKeyFor(d.snapshot().rows[0] && { owner: "plc", family: "Test-Model-1M", revision: "r1" }));
  assert.ok(isDiscoveredTier(tier));
  assert.deepEqual(Object.keys(host.getState().tiers), [...before, tier], "added to the running host only");
  assert.deepEqual(calls, [["add", tier], ["use", tier]]);
  const cfg = host.tierConfig(tier);
  assert.equal(cfg.adapter, "wllama");
  assert.equal(cfg.fileSet.entrypoint.name, "test-model.gguf");
  assert.equal(cfg.fileSet.entrypoint.bytes, 4000);
  assert.match(cfg.fileSet.entrypoint.sha256, /^[0-9a-f]{64}$/);
  assert.equal(cfg.fileSet.directory[0], DIR);
  assert.equal(cfg.context.n_ctx, 2048);
  // the folder the engine reads is the folder the installer wrote, and the file in it is the pinned file
  const dir = await (await opfs.handle.getDirectoryHandle(DIR)).getDirectoryHandle(cfg.fileSet.directory[1]);
  const bytes = new Uint8Array(await (await (await dir.getFileHandle("test-model.gguf")).getFile()).arrayBuffer());
  assert.equal(sha(bytes), cfg.fileSet.entrypoint.sha256);
  // the host does not touch those files itself
  await assert.rejects(host.install(tier), { code: "file-set-managed" });
  // the row says loaded and in use, and a shipped language list never shows it
  const row = discoveredRows(d.snapshot())[0];
  assert.deepEqual([row.state, row.inUse, row.canUse], ["loaded", true, true]);
  assert.equal(languageRows(host.getState()).some((x) => x.id === tier), false);
  assert.equal(languageRows(host.getState()).length, before.length);
  // using it again adds nothing twice
  await d.use(key);
  assert.equal(Object.keys(host.getState().tiers).length, before.length + 1);
});

test("a second model added to the CDN needs no change: it is listed, downloaded, used, and the first is untouched", async () => {
  const { d, host, cdn } = await rig([{ family: "Test-Model-1M", revision: "r1" }]);
  await d.init(); await d.optIn();
  cdn.setCatalogue((() => {
    const two = buildFakeCdn({ models: [{ family: "Test-Model-1M", revision: "r1" }, { family: "Other-Model-2M", revision: "rev9", discovery: { displayName: "Other Model 2M", entrypoint: "other.gguf", order: 20 }, ggufBytes: 6000 }] });
    for (const [u, b] of two.urls) if (!cdn.urls.has(u) || u.endsWith("catalog.json")) cdn.urls.set(u, b);
    return two.catalogue;
  })());
  await d.refresh();
  const rows = d.snapshot().rows;
  assert.equal(rows.length, 2);
  const other = rows.find((r) => r.label === "Other Model 2M");
  await d.download(other.key);
  await until(d, (x) => x.rows.find((r) => r.key === other.key).installed);
  const r = await d.use(other.key);
  assert.equal(r.started, true);
  assert.equal(host.tierConfig(r.tier).fileSet.entrypoint.bytes, 6000);
  assert.equal(host.tierConfig(r.tier).fileSet.entrypoint.name, "other.gguf");
  assert.equal(d.snapshot().rows.find((x) => x.key === rows.find((q) => q.label !== "Other Model 2M").key).canUse, false, "the first is not downloaded: not usable");
});

test("removing a model that is in memory frees it first; a model with no chat engine has no Use", async () => {
  const { d, calls } = await rig([{ family: "Test-Model-1M", revision: "r1" }]);
  await d.init(); await d.optIn();
  const key = d.snapshot().rows[0].key;
  await d.download(key); await until(d, (x) => x.rows[0].installed && !x.rows[0].busy);
  const { tier } = await d.use(key);
  await d.remove(key);
  assert.deepEqual(calls.at(-1), ["unload", tier]);
  assert.equal(d.snapshot().rows[0].installed, false);
  const bare = createModelDiscovery({ getRoot: () => ROOT + "models/", storage: memoryStorage(), files: createOpfsFileSetStore({ getRoot: async () => fakeOpfsRoot().handle, dirName: DIR }), sha256Hex, hasher, createHttpSource });
  await bare.init();
  await assert.rejects(bare.use("none"), { code: "unknown" });
});

test("the real SmolLM2-360M catalogue row makes a language entry with the pinned GGUF", async () => {
  const entry = JSON.parse(readFileSync(new URL("./fixtures/discovery/smol360-catalog-entry.json", import.meta.url), "utf8"));
  const bytes = new Uint8Array(readFileSync(new URL("./fixtures/discovery/smol360-MANIFEST.json", import.meta.url)));
  const { rows } = readCatalogue({ schema: "aiofourown-cdn-catalog/1", origin: "https://cdn.aiofourown.com", families: [entry] }, { sourceRoot: "https://cdn.aiofourown.com/" });
  const m = await checkManifestBytes(bytes, rows[0], async (b) => sha(b));
  const e = languageEntry(rows[0], m, { directory: [DIR, "set"] });
  const host = createModelHost({ catalog: withDeriveEntry(legacyCatalog()), envProbe: async () => GPU, userAgent: () => "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0", settings: null, createWorker: () => { throw new Error("no worker"); } });
  await host.init().catch(() => {});
  const r = await host.addTier(e);
  assert.equal(r.fileSet, true);
  const f = host.tierConfig(e.key).fileSet.entrypoint;
  assert.equal(f.bytes, 229733280);
  assert.equal(f.sha256, "c3608933eb6e5763b87f769bda40c204dc158333668c7af214644fe39da58627");
  assert.equal(host.getState().tiers[e.key].info.contextWindowTokens, 4096);
});
