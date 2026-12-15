// The sender asks the page catalogue for the files of the selected tier (local-models.js modelArtifact). Witness T2898: for a discovered tier that threw "unknown tier".
// (Loading a discovered language model (docs/MODEL-DISCOVERY.md, "Loading"): a model published on the CDN with a verified file set becomes a tier of the RUNNING model host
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
  const catalog = withDeriveEntry(legacyCatalog());
  const host = createModelHost({ catalog, envProbe: async () => GPU, userAgent: () => "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0", settings: null, createWorker: () => { throw new Error("no worker"); } });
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
  return { catalog, cdn, d, host, calls, chat, files, opfs };
}


for (const family of ["Test-Model-1M", "Another-Model-2M"]) {
  test("the page catalogue gives the files of a discovered tier (" + family + "), the same ones the host loads, with no code for the model", async () => {
    const { catalog, d, host } = await rig([{ family, revision: "r1" }]);
    await d.init(); await d.optIn();
    const key = d.snapshot().rows[0].key;
    await d.download(key);
    await until(d, (x) => x.rows[0].installed && !x.rows[0].busy);
    const r = await d.use(key);
    assert.equal(r.started, true, JSON.stringify(r));
    const files = catalog.tierFiles(r.tier, undefined, catalog.defaultVariant);
    assert.ok(files.length > 0 && files.every((f) => f.path && f.bytes > 0 && /^[0-9a-f]{64}$/.test(f.sha256)));
    const hostFiles = host.tierConfig(r.tier).files ?? catalog.tierFiles(r.tier);
    assert.deepEqual(files.map((f) => [f.path, f.bytes, f.sha256]), hostFiles.map((f) => [f.path, f.bytes, f.sha256]));
    assert.throws(() => catalog.tierFiles("more-never-added"), /unknown tier/, "a tier nobody added is still unknown");
  });
}
