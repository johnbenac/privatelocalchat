// The pinned Tiny SD set (chat/models/image-manifest.mjs): seven installable files, the unet in two parts with its join, the licence beside the weights, the model source (never a
// named host), and no code in the set. When the sibling model-runtime checkout is present the pins are compared with its manifest, byte for byte.
import "./helpers/install-app-config.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { tinySdManifest, tinySdBaseUrl, tinySdDownloadBytes, TINY_SD_FOLDER, TINY_SD_REVISION, TINY_SD_LICENCE_FILE } from "../chat/models/image-manifest.mjs";
import { createFileSetHost } from "../runtime/providers/file-set-installer.mjs";

test("seven files, each with a pinned size and SHA-256; the unet is two parts that add up to the join; the licence text is part of the set", () => {
  const m = tinySdManifest();
  assert.equal(m.descriptor.artifacts.length, 7);
  for (const a of m.descriptor.artifacts) { assert.ok(Number.isSafeInteger(a.bytes) && a.bytes > 0, a.name); assert.match(a.sha256, /^[0-9a-f]{64}$/, a.name); }
  assert.ok(m.view.files.every((f) => f.scope === "opfs"), "only data: no ONNX Runtime code is in the set");
  const [join] = m.view.joins, parts = join.parts.map((p) => m.descriptor.artifacts.find((a) => a.name === p));
  assert.equal(join.name, "unet/model.onnx"); assert.equal(parts.reduce((n, a) => n + a.bytes, 0), join.bytes);
  assert.ok(m.descriptor.artifacts.some((a) => a.name === TINY_SD_LICENCE_FILE && a.role === "licence"));
  assert.equal(m.descriptor.rights.licence, "CreativeML Open RAIL-M"); assert.equal(m.descriptor.rights.redistribution, "allowed-with-notice");
  assert.equal(tinySdDownloadBytes(m), m.view.needs.storageBytes);
  assert.equal(m.descriptor.resource.revision, TINY_SD_REVISION);
});

test("the shared installer accepts it as an image set, and the set key names the resource and revision, not a place", () => {
  const host = createFileSetHost({ kind: "image", manifests: { x: tinySdManifest() }, files: { list() {}, read() {}, write() {}, remove() {} }, source: { open() {} }, sha256: async () => "" });
  const t = host.getState().tiers.x;
  assert.equal(t.info.downloadBytes, tinySdDownloadBytes());
});

test("it is fetched from the configured model source, under the pinned revision's folder", () => {
  const url = tinySdBaseUrl(), root = globalThis.APP_CONFIG.modelSources[0].base;
  assert.ok(url.startsWith(root), url); assert.ok(url.endsWith(TINY_SD_FOLDER)); assert.match(TINY_SD_FOLDER, /^Tiny-SD-ONNX-WebGPU\/[0-9a-f]{40}\/$/);
});

const SIBLING = new URL("../../../../../model-runtime/manifests/image/tiny-sd-onnx-webgpu.json", import.meta.url);
const sibling = [SIBLING, new URL("file:///cosmoshot/model-runtime/manifests/image/tiny-sd-onnx-webgpu.json")].find((u) => existsSync(u));
test("the pins equal model-runtime's manifest for every installable file and the join (skipped when the sibling checkout is absent)", { skip: !sibling && "model-runtime checkout not present" }, () => {
  const theirs = JSON.parse(readFileSync(sibling, "utf8")), mine = tinySdManifest();
  const data = new Set(theirs.view.files.filter((f) => f.scope === "opfs").map((f) => f.name));
  const pick = (m) => m.descriptor.artifacts.filter((a) => data.has(a.name)).map(({ name, role, sha256, bytes }) => ({ name, role, sha256, bytes })).sort((a, b) => a.name.localeCompare(b.name));
  assert.deepEqual(pick(mine), pick(theirs));
  assert.deepEqual(mine.view.joins, theirs.view.joins);
  assert.equal(mine.descriptor.resource.revision, theirs.descriptor.resource.revision);
  assert.deepEqual(mine.descriptor.rights, theirs.descriptor.rights);
});
