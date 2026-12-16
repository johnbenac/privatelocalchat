// The image model as a row (chat/models/models-view.mjs imageRows): the same states and words as every model, and the device words.
import test from "node:test";
import assert from "node:assert/strict";
import { imageRows, imageAdvisories, stateLine, toggleAction, ACTION_LABEL } from "../chat/models/models-view.mjs";
import { rowParts } from "../chat/shell/model-row.mjs";

const base = { ref: "tiny-sd", kind: "image", label: "Tiny SD", licence: "CreativeML Open RAIL-M", sizeBytes: 1_093_000_000, remainingBytes: 1_093_000_000, bytesOnDevice: 0, installed: false, missing: [],
  busy: null, transfer: null, loadState: "unloaded", recovery: { pending: false, phase: "idle" }, device: { ok: true, reason: null, advisory: [] }, filesAvailable: true, removal: null };
const one = (over) => imageRows({ ...base, ...over })[0];

test("none: the size is shown and Download is the action", () => {
  const vm = one({}); assert.equal(vm.state, "none"); assert.equal(stateLine(vm), "Not downloaded (1.09 GB)"); assert.equal(ACTION_LABEL[toggleAction(vm)], "Download"); assert.equal(vm.kind, "image"); assert.equal(vm.inUse, false);
});
test("downloading: progress comes from the transfer; Cancel is the action", () => {
  const vm = one({ busy: "install", transfer: { bytesDone: 500, bytesTotal: 1000 }, recovery: { pending: true, phase: "downloading" } });
  assert.equal(vm.state, "downloading"); assert.equal(vm.progress, 0.5); assert.equal(stateLine(vm), "Downloading 50%"); assert.equal(toggleAction(vm), "cancel"); assert.equal(rowParts(vm).progress, 0.5);
});
test("waiting phases say why, in words", () => {
  const w = (phase, extra = {}) => stateLine(one({ recovery: { pending: true, phase, ...extra } }));
  assert.match(w("offline"), /Waiting for the connection/); assert.match(w("another-tab"), /Another tab/); assert.match(w("retrying"), /trying again/); assert.match(w("retrying", { reason: "stalled" }), /stalled/);
});
test("checking the saved files is shown as work, not as a state of its own", () => assert.equal(stateLine(one({ busy: "verify" })), "Checking the saved files…"));
test("downloaded: hollow, with the size on the device, 'not in memory'; the installed set stays downloaded however the engine is", () => {
  const vm = one({ installed: true, bytesOnDevice: 1_093_000_000, remainingBytes: 0 });
  assert.equal(vm.state, "downloaded"); assert.match(stateLine(vm), /^Downloaded \(1\.09 GB\) · not in memory$/);
  assert.equal(one({ installed: true, bytesOnDevice: 1, remainingBytes: 0, loadState: "ready" }).state, "loaded", "the vocabulary has loaded, for T1595 to feed");
  assert.equal(one({ installed: true, bytesOnDevice: 1, remainingBytes: 0, loadState: "loading" }).state, "loading");
});
test("failed: the reason is on the row and the action is to try again", () => {
  const vm = one({ recovery: { pending: false, phase: "download-failed", detail: "checksum mismatch for vae" } });
  assert.equal(vm.state, "failed"); assert.equal(stateLine(vm), "Did not download. Checksum mismatch for vae."); assert.equal(stateLine(vm, { picker: true }), "Did not download. Checksum mismatch for vae. Choose it to try again."); assert.equal(toggleAction(vm), "retry");
});
test("a download the browser cut short for lack of room for this site says so plainly, not the browser's quota message", () => {
  const vm = one({ recovery: { pending: false, phase: "download-failed", detail: "The operation failed because it would cause the application to exceed its storage quota." } });
  assert.equal(vm.state, "failed");
  assert.match(vm.error, /would not keep all the files for this site/);
  assert.doesNotMatch(vm.error, /quota/i);
});

test("partly downloaded files are said to be kept, so Remove has something to free", () => {
  const vm = one({ bytesOnDevice: 300_000_000, remainingBytes: 793_000_000 });
  assert.equal(vm.state, "none"); assert.equal(vm.partial, true); assert.match(vm.note, /300 MB of the files are kept/);
});
test("no WebGPU: 'Not available in this browser', no action, and no advice about a device that cannot run it", () => {
  const vm = one({ device: { ok: false, reason: "no-webgpu", advisory: [] } });
  assert.equal(stateLine(vm), "Not available in this browser"); assert.equal(toggleAction(vm), "wait"); assert.deepEqual(vm.advisories, []);
  assert.equal(one({ filesAvailable: false }).unavailable, true);
});
test("no WebGPU but files already kept: still downloaded, so they can be removed", () => {
  const vm = one({ device: { ok: false, reason: "no-webgpu", advisory: [] }, installed: true, bytesOnDevice: 5, remainingBytes: 0 });
  assert.equal(vm.state, "downloaded"); assert.equal(vm.unavailable, false);
});
test("the words: phone, graphics, memory (Brand's wording); the peak is always 'on one computer'; no shader-f16 is not advice", () => {
  const w = Object.fromEntries(imageAdvisories({ ok: true, advisory: [{ code: "phone" }, { code: "software-adapter" }, { code: "no-shader-f16" }, { code: "buffer-limit", maxBufferSize: 2 ** 30 }, { code: "memory-below-peak", deviceMemoryGB: 4, peakBytes: 10e9 }, { code: "memory-unknown", peakBytes: 10e9 }] }).map((a) => [a.code, a.text]));
  assert.equal(w.phone, "On a phone this may be slow, or may not work.");
  assert.equal(w["software-adapter"], "This browser has no graphics card to draw with, so a picture may take a very long time.");
  assert.equal(w["buffer-limit"], "This device's graphics memory may be too small to draw, so it may not work.");
  assert.equal(w["memory-below-peak"], "On one computer drawing peaked near 10 GB. This device reports 4 GB, which may not be enough.");
  assert.equal(w["memory-unknown"], "On one computer drawing peaked near 10 GB. This browser does not say how much memory this device has.");
  assert.equal(w["no-shader-f16"], undefined);
  for (const t of Object.values(w)) assert.ok(!/16-bit|shader|requestAdapter/i.test(t), t);
  for (const t of Object.values(w)) assert.ok(!/free|instant|fast|light/i.test(t), t);
  assert.deepEqual(imageAdvisories(null), []);
});
test("nothing without a snapshot", () => assert.deepEqual(imageRows(null), []));

test("Tiny SD is not offered where it cannot draw: no 16-bit shaders, or Safari; other advice stays advice", async () => {
  const { canRun } = await import("../chat/models/image-model.mjs");
  const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
  const SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15";
  const ok = { kind: "image", ok: true, reason: null, advisory: [{ code: "memory-unknown" }] };
  assert.deepEqual(canRun(ok, CHROME), ok);
  assert.deepEqual(canRun({ ...ok, advisory: [{ code: "no-shader-f16" }] }, CHROME), { kind: "image", ok: false, reason: "no-shader-f16", advisory: [{ code: "no-shader-f16" }] });
  assert.equal(canRun(ok, SAFARI).reason, "safari");
  assert.equal(canRun(ok, SAFARI).ok, false);
  const none = { kind: "image", ok: false, reason: "no-webgpu", advisory: [] };
  assert.equal(canRun(none, SAFARI), none, "no WebGPU stays the reason");
  assert.equal(canRun(null, CHROME), null);
});
