// The image model controller (chat/models/image-model.mjs) over the shared file-set installer and download recovery, with a real OPFS-shaped store (an in-memory stand-in) and a
// fake source. A shrunk Tiny SD set (the real names, roles, the unet in two parts and its join) with a few bytes per file: no real download is ever started here.
import "./helpers/install-app-config.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createImageModel, consentText, IMAGE_INTENT_KEY } from "../chat/models/image-model.mjs";
import { createOpfsFileSetStore } from "../chat/models/image-files.mjs";
import { tinySdManifest, TINY_SD_REF } from "../chat/models/image-manifest.mjs";
import { imageRows, stateLine, toggleAction } from "../chat/models/models-view.mjs";
import { fakeOpfsRoot } from "./helpers/fake-opfs.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const bytesFor = (name, n) => Uint8Array.from({ length: n }, (_, i) => (name.charCodeAt(i % name.length) * 31 + i * 7) & 255);
// a shrunk set: every real file name, a different small size each, the unet's join computed over the two parts
function shrunk() {
  const real = tinySdManifest();
  const contents = new Map();
  const files = real.descriptor.artifacts.map((a, i) => { const b = bytesFor(a.name, 30 + i * 3); contents.set(a.name, b); return [a.name, a.role, b.length, sha(b)]; });
  const whole = Buffer.concat(real.view.joins[0].parts.map((p) => contents.get(p)));
  const joins = [{ ...real.view.joins[0], bytes: whole.length, sha256: sha(whole) }];
  return { manifest: tinySdManifest({ files, joins }), contents, total: [...contents.values()].reduce((n, b) => n + b.length, 0) };
}
function fakeSource(contents, { lie = {}, hold = null } = {}) {
  const opens = [];
  return {
    opens,
    async open({ name, offset }) {
      opens.push({ name, offset });
      if (hold) await hold(name);
      const all = lie[name] ?? contents.get(name);
      const rest = all.slice(offset);
      let at = 0;
      return { offset, body: new ReadableStream({ pull(c) { if (at >= rest.length) { c.close(); return; } c.enqueue(rest.slice(at, at + 11)); at += 11; } }) };
    },
  };
}
const memoryStorage = () => { const m = new Map(); return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
const WEBGPU = { webgpu: { available: true, shaderF16: true, isFallbackAdapter: false, maxBufferSize: 4 * 2 ** 30 }, deviceMemoryGB: 8 };
function rig({ env = WEBGPU, answer = true, online = () => true, lie, hold, storage = memoryStorage(), opfs = fakeOpfsRoot(), ua = "Mozilla/5.0 (X11; Linux x86_64)" } = {}) {
  const set = shrunk(), store = createOpfsFileSetStore({ getRoot: async () => opfs.handle }), source = fakeSource(set.contents, { lie, hold }), asked = [];
  const model = createImageModel({ manifest: set.manifest, files: store, source, getEnv: async () => env, userAgent: () => ua, maxTouchPoints: () => 0, storage,
    ask: async (title, message, label) => { asked.push({ title, message, label }); return answer; }, recoveryOptions: { lock: null, online, pollMs: 50 } });
  return { model, set, store, source, storage, asked, opfs };
}
const until = (model, pred, ms = 4000) => new Promise((resolve, reject) => {
  const t = setTimeout(() => { off(); reject(new Error("timed out; last " + JSON.stringify({ r: model.snapshot().recovery, installed: model.snapshot().installed }))); }, ms);
  const off = model.subscribe((s) => { if (pred(s)) { clearTimeout(t); off(); resolve(s); } });
  if (pred(model.snapshot())) { clearTimeout(t); off(); resolve(model.snapshot()); }
});

test("a fresh device: not downloaded, with the size, and nothing is fetched or asked", async () => {
  const r = rig(); const snap = await r.model.init();
  assert.equal(snap.installed, false); assert.equal(snap.sizeBytes, r.set.total); assert.equal(snap.bytesOnDevice, 0);
  const [vm] = imageRows(snap);
  assert.equal(vm.state, "none"); assert.match(stateLine(vm), /^Not downloaded \(/); assert.equal(toggleAction(vm), "download");
  assert.deepEqual(r.source.opens, []); assert.deepEqual(r.asked, []);
});

test("Download asks first with the size and the licence notice, then fetches, verifies, joins and reports downloaded (never loaded)", async () => {
  const r = rig(); await r.model.init();
  assert.deepEqual(await r.model.download(), { started: true });
  assert.equal(r.asked.length, 1);
  assert.match(r.asked[0].message, /GB|MB|KB/); assert.match(r.asked[0].message, /CreativeML Open RAIL-M/); assert.match(r.asked[0].message, /not sent anywhere/);
  const done = await until(r.model, (s) => s.installed);
  assert.equal(done.bytesOnDevice, r.set.total);
  const [vm] = imageRows(done);
  assert.equal(vm.state, "downloaded"); assert.equal(done.loadState, "unloaded", "the files being there does not load the engine");
  assert.equal(toggleAction(vm), "load", "the vocabulary's next step; the Settings page offers no Load in this card");
  const names = (await r.store.list(r.model.setId)).map((f) => f.name).sort();
  assert.deepEqual(names, [...r.set.contents.keys()].sort(), "all seven files, the licence beside the weights");
  assert.equal(r.storage.getItem(IMAGE_INTENT_KEY), null, "the request is cleared when it is done");
  assert.match(await r.model.readLicence(), /./);
});

test("declining the question starts nothing and writes no request", async () => {
  const r = rig({ answer: false }); await r.model.init();
  assert.deepEqual(await r.model.download(), { started: false, reason: "declined" });
  assert.equal(r.storage.getItem(IMAGE_INTENT_KEY), null); assert.deepEqual(r.source.opens, []);
});

test("without WebGPU it is not available: the row says so in plain words, Download is refused, nothing is asked", async () => {
  const r = rig({ env: { webgpu: { available: false }, deviceMemoryGB: 8 } }); const snap = await r.model.init();
  const [vm] = imageRows(snap);
  assert.equal(vm.unavailable, true); assert.equal(stateLine(vm), "Not available in this browser"); assert.equal(toggleAction(vm), "wait"); assert.deepEqual(vm.advisories, []);
  assert.deepEqual(await r.model.download(), { started: false, reason: "no-webgpu" });
  assert.deepEqual(r.asked, []); assert.deepEqual(r.source.opens, []);
});

test("a phone is told the plain warning and still may download; the ten-gigabyte peak is only ever 'measured on one computer'", async () => {
  const phone = rig({ env: { ...WEBGPU, deviceMemoryGB: 4, webgpu: { ...WEBGPU.webgpu, maxBufferSize: 2 ** 30 } }, ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" });
  const [vm] = imageRows(await phone.model.init());
  const text = vm.advisories.map((a) => a.text);
  assert.ok(text.includes("On a phone this may be slow, or may not work."));
  assert.ok(text.some((t) => /about 10 GB of memory at its peak \(measured on one computer\)/.test(t)));
  assert.ok(vm.advisories.some((a) => a.code === "buffer-limit"));
  assert.equal(vm.unavailable, false);
  assert.deepEqual(await phone.model.download(), { started: true }, "advice never stops a download");
  await until(phone.model, (s) => s.installed);
  // a desktop with the memory reading at the browser's cap says it does not know, and still never claims the peak for this device
  const desk = imageRows(await rig().model.init())[0].advisories.map((a) => a.text);
  assert.ok(desk.every((t) => !/phone/.test(t)) && desk.some((t) => /does not say how much memory/.test(t)));
});

test("a file that arrives with wrong bytes is refused: nothing of it is kept and the row says failed", async () => {
  const set = shrunk(), liar = [...set.contents.keys()][3];
  const r = rig({ lie: {} }); // replaced below with the same set
  const bad = Uint8Array.from(set.contents.get(liar)); bad[0] ^= 255;
  const r2 = (() => { const opfs = fakeOpfsRoot(), store = createOpfsFileSetStore({ getRoot: async () => opfs.handle }), storage = memoryStorage(), source = fakeSource(set.contents, { lie: { [liar]: bad } });
    return { store, storage, model: createImageModel({ manifest: set.manifest, files: store, source, getEnv: async () => WEBGPU, storage, ask: async () => true, recoveryOptions: { lock: null, pollMs: 50 } }) }; })();
  await r2.model.init(); await r2.model.download();
  const failed = await until(r2.model, (s) => s.recovery.phase === "download-failed");
  const [vm] = imageRows(failed);
  assert.equal(vm.state, "failed"); assert.match(vm.error, /checksum mismatch/); assert.equal(toggleAction(vm), "retry");
  assert.ok(!(await r2.store.list(r2.model.setId)).some((f) => f.name === liar), "the refused file is not on the device");
  assert.equal(r2.storage.getItem(IMAGE_INTENT_KEY), null, "a permanent failure does not retry for ever");
  void r;
});

test("a damaged file at its own length is found by Check files, removed, and the next download fetches only it", async () => {
  const r = rig(); await r.model.init(); await r.model.download(); await until(r.model, (s) => s.installed);
  const part = "unet/model.onnx.part2", good = await r.store.read(r.model.setId, part);
  const flipped = Uint8Array.from(good); flipped[2] ^= 1; await r.store.write(r.model.setId, part, flipped);
  assert.equal(r.model.snapshot().installed, true, "lengths alone do not show it");
  const res = await r.model.check();
  assert.deepEqual(res.removed, [part]); assert.equal(res.installed, false);
  assert.equal(imageRows(r.model.snapshot())[0].state, "none"); assert.ok(imageRows(r.model.snapshot())[0].partial);
  r.source.opens.length = 0;
  await r.model.download();
  await until(r.model, (s) => s.installed);
  assert.deepEqual(r.source.opens.map((o) => o.name), [part], "only the damaged part is fetched again");
});

test("Remove frees the files, says how much, and a later Download starts from nothing", async () => {
  const r = rig(); await r.model.init(); await r.model.download(); await until(r.model, (s) => s.installed);
  const res = await r.model.remove();
  assert.equal(res.freedBytes, r.set.total);
  assert.deepEqual(await r.store.list(r.model.setId), []); assert.equal(r.model.snapshot().installed, false); assert.equal(r.model.snapshot().removal.freedBytes, r.set.total);
  assert.equal(imageRows(r.model.snapshot())[0].state, "none");
  await r.model.download(); await until(r.model, (s) => s.installed);
  assert.equal(r.model.snapshot().removal, null, "the 'freed' note is cleared by the next download");
});

test("Cancel stops the transfer, keeps what was verified, and leaves no request behind", async () => {
  let release; const gate = new Promise((res) => { release = res; });
  const r = rig({ hold: async (name) => { if (name === "unet/model.onnx.part1") await gate; } });
  await r.model.init(); await r.model.download();
  while (!r.source.opens.some((o) => o.name === "unet/model.onnx.part1")) await new Promise((res) => setTimeout(res, 5)); // the transfer is now held at the second file
  r.model.cancel(); release();
  await until(r.model, (s) => !s.busy && !s.recovery.pending);
  assert.equal(r.storage.getItem(IMAGE_INTENT_KEY), null);
  const s = r.model.snapshot();
  assert.equal(s.installed, false); assert.ok(s.bytesOnDevice > 0, "the first file was verified and is kept");
  assert.equal(imageRows(s)[0].state, "none");
});

test("offline the request waits, says so, and goes on by itself when the connection returns", async () => {
  let up = false; const r = rig({ online: () => up });
  await r.model.init(); await r.model.download();
  const waiting = await until(r.model, (s) => s.recovery.phase === "offline");
  const [vm] = imageRows(waiting);
  assert.equal(vm.state, "downloading"); assert.match(vm.progressNote, /Waiting for the connection/); assert.deepEqual(r.source.opens, []);
  up = true; r.model.wake();
  await until(r.model, (s) => s.installed);
});

test("a request left by a reload goes on by itself without asking again; a reopened page with the files sees them without the network", async () => {
  const storage = memoryStorage(), opfs = fakeOpfsRoot();
  const first = rig({ storage, opfs, online: () => false }); await first.model.init(); await first.model.download();
  await until(first.model, (s) => s.recovery.phase === "offline");
  assert.ok(storage.getItem(IMAGE_INTENT_KEY), "the request is kept");
  const second = createImageModel({ manifest: first.set.manifest, files: first.store, source: first.source, getEnv: async () => WEBGPU, storage, ask: async () => { throw new Error("must not ask again"); }, recoveryOptions: { lock: null, pollMs: 50 } });
  await second.init();
  await until(second, (s) => s.installed);
  const third = createImageModel({ manifest: first.set.manifest, files: first.store, source: { async open() { throw new Error("no network"); } }, getEnv: async () => WEBGPU, storage, ask: async () => false, recoveryOptions: { lock: null, online: () => false } });
  const snap = await third.init();
  assert.equal(snap.installed, true, "downloaded, found from the saved files alone");
});

test("a browser that cannot keep the files says so and refuses to start", async () => {
  const set = shrunk(), opfs = fakeOpfsRoot(), store = createOpfsFileSetStore({ getRoot: async () => opfs.handle });
  const model = createImageModel({ manifest: set.manifest, files: store, source: fakeSource(set.contents), getEnv: async () => WEBGPU, storage: memoryStorage(), filesAvailable: () => false, ask: async () => true, recoveryOptions: { lock: null } });
  const [vm] = imageRows(await model.init());
  assert.equal(vm.unavailable, true); assert.equal(vm.unavailableReason, "no-storage");
  assert.deepEqual(await model.download(), { started: false, reason: "no-storage" });
});

test("the question names the size, and says how much is left when part of it is already kept", () => {
  assert.match(consentText({ label: "Tiny SD", downloadBytes: 1_093_000_000, remainingBytes: 1_093_000_000 }), /The download is 1\.09 GB/);
  assert.match(consentText({ label: "Tiny SD", downloadBytes: 1_093_000_000, remainingBytes: 300_000_000 }), /0\.30 GB still to download \(1\.09 GB in all\)/);
  assert.ok(TINY_SD_REF);
});
