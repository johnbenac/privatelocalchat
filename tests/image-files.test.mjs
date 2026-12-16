// The two things the shared file-set installer asks of PLC for the image model: where files are kept (OPFS) and where they come from (the model source).
import test from "node:test";
import assert from "node:assert/strict";
import { createOpfsFileSetStore, createHttpSource, hasher, sha256Hex, storeAvailable } from "../chat/models/image-files.mjs";
import { fakeOpfsRoot } from "./helpers/fake-opfs.mjs";

const bytes = (n, seed = 1) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + seed) & 255);
const SET = "resource:model/x@rev";
const drain = async (stream) => { const r = stream.getReader(), parts = []; for (;;) { const s = await r.read(); if (s.done) break; parts.push(s.value); } return Buffer.concat(parts); };

test("a file written with write() is listed by its relative path, read back whole, and streamed", async () => {
  const { handle } = fakeOpfsRoot(), store = createOpfsFileSetStore({ getRoot: async () => handle });
  assert.deepEqual(await store.list(SET), []);
  await store.write(SET, "unet/model.onnx.part1", bytes(10));
  await store.write(SET, "LICENSE.md", bytes(4, 9));
  assert.deepEqual((await store.list(SET)).sort((a, b) => a.name.localeCompare(b.name)), [{ name: "LICENSE.md", bytes: 4 }, { name: "unet/model.onnx.part1", bytes: 10 }]);
  assert.deepEqual(await store.read(SET, "unet/model.onnx.part1"), bytes(10));
  assert.equal(await store.read(SET, "nope"), null);
  assert.deepEqual([...await drain(await store.readStream(SET, "LICENSE.md"))], [...bytes(4, 9)]);
  assert.equal(await store.readStream(SET, "unet/none"), null);
  assert.equal(await store.size(SET), 14);
});

test("a staged write is invisible until commit, abort drops it, and a replaced file keeps the old bytes until commit", async () => {
  const { handle } = fakeOpfsRoot(), store = createOpfsFileSetStore({ getRoot: async () => handle });
  const w = await store.openWrite(SET, "a/b.bin");
  await w.append(bytes(5)); await w.append(bytes(5, 3));
  assert.deepEqual(await store.list(SET), [], "a file still being written is not a complete file");
  await w.commit();
  assert.equal((await store.read(SET, "a/b.bin")).length, 10);
  const again = await store.openWrite(SET, "a/b.bin");
  await again.append(bytes(3));
  assert.equal((await store.read(SET, "a/b.bin")).length, 10, "the old file stays whole while a new one is staged");
  await again.abort();
  assert.equal((await store.read(SET, "a/b.bin")).length, 10);
  const fresh = await store.openWrite(SET, "c/new.bin"); await fresh.append(bytes(2)); await fresh.abort();
  assert.equal(await store.read(SET, "c/new.bin"), null, "an aborted new file leaves nothing, not even an empty placeholder");
});

test("remove drops one file or the whole set and tolerates what is not there", async () => {
  const { handle } = fakeOpfsRoot(), store = createOpfsFileSetStore({ getRoot: async () => handle });
  await store.write(SET, "x/one", bytes(3)); await store.write(SET, "two", bytes(4)); await store.write("other@1", "keep", bytes(2));
  await store.remove(SET, "x/one");
  assert.deepEqual(await store.list(SET), [{ name: "two", bytes: 4 }]);
  await store.remove(SET, "x/missing"); await store.remove("nothing@0", "a"); await store.remove("nothing@0");
  await store.remove(SET);
  assert.deepEqual(await store.list(SET), []);
  assert.equal(await store.size("other@1"), 2, "another set is untouched");
});

test("a set id never becomes a path that leaves the store's folder", async () => {
  const { handle, node } = fakeOpfsRoot(), store = createOpfsFileSetStore({ getRoot: async () => handle });
  await store.write("../../etc@1", "f", bytes(1));
  assert.deepEqual([...node.children.keys()], ["plc-image-models"]);
  assert.deepEqual([...node.children.get("plc-image-models").children.keys()], [".._.._etc_1"], "one plain folder name, no separators");
});

test("hashing: the incremental hasher and the one-shot agree with a known digest", async () => {
  const h = hasher(); h.update(new TextEncoder().encode("ab")); h.update(new TextEncoder().encode("c"));
  const abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  assert.equal(await h.digest(), abc);
  assert.equal(await sha256Hex(new TextEncoder().encode("abc")), abc);
});

test("storeAvailable needs private storage and a writer that publishes on close", () => {
  assert.equal(storeAvailable({ navigator: { storage: { getDirectory() {} } }, FileSystemFileHandle: { prototype: { createWritable() {} } } }), true);
  assert.equal(storeAvailable({ navigator: { storage: { getDirectory() {} } }, FileSystemFileHandle: { prototype: {} } }), false);
  assert.equal(storeAvailable({ navigator: {} }), false);
});

const respond = (status, body, headers = {}) => ({ ok: status >= 200 && status < 300, status, headers: new Headers(headers), body: body ? new ReadableStream({ start(c) { c.enqueue(body); c.close(); } }) : null });
test("the source asks the configured base for the file, ranged when a file is resumed", async () => {
  const seen = [];
  const source = createHttpSource({ base: () => "https://models.example.test/m/Tiny/rev", fetchImpl: async (url, init) => { seen.push({ url, range: init.headers?.Range }); return init.headers?.Range ? respond(206, bytes(4), { "content-range": "bytes 6-9/10" }) : respond(200, bytes(10)); } });
  const first = await source.open({ name: "unet/model.onnx.part1", offset: 0 });
  assert.equal(first.offset, 0);
  const resumed = await source.open({ name: "unet/model.onnx.part1", offset: 6 });
  assert.equal(resumed.offset, 6);
  assert.deepEqual(seen, [{ url: "https://models.example.test/m/Tiny/rev/unet/model.onnx.part1", range: undefined }, { url: "https://models.example.test/m/Tiny/rev/unet/model.onnx.part1", range: "bytes=6-" }]);
});

test("a server that ignores the range starts the file again; a wrong range is refused; an error status carries its number", async () => {
  const ignoring = createHttpSource({ base: () => "https://m.test/", fetchImpl: async () => respond(200, bytes(10)) });
  assert.equal((await ignoring.open({ name: "f", offset: 6 })).offset, 0);
  const wrong = createHttpSource({ base: () => "https://m.test/", fetchImpl: async () => respond(206, bytes(4), { "content-range": "bytes 0-3/10" }) });
  await assert.rejects(wrong.open({ name: "f", offset: 6 }), { code: "bad-range" });
  const gone = createHttpSource({ base: () => "https://m.test/", fetchImpl: async () => respond(404, null) });
  await assert.rejects(gone.open({ name: "f" }), (e) => e.status === 404 && /HTTP 404/.test(e.message));
});

test("a connection that never answers is given up on with a plain message, and Stop is an AbortError", async () => {
  const hang = (url, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
  const slow = createHttpSource({ base: () => "https://m.test/", fetchImpl: hang, connectTimeoutMs: 20 });
  await assert.rejects(slow.open({ name: "f" }), { code: "connect-timeout" });
  const stop = new AbortController(), pending = createHttpSource({ base: () => "https://m.test/", fetchImpl: hang }).open({ name: "f", signal: stop.signal });
  stop.abort();
  await assert.rejects(pending, { name: "AbortError" });
});

test("a body handed over in views of a large buffer (Safari) reaches the installer in pieces that own their bytes, in order, within the limit", async () => {
  const { MAX_FILE_SET_CHUNK_BYTES } = await import("../runtime/providers/file-set-installer.mjs");
  const { boundedChunks } = await import("../chat/models/image-files.mjs");
  const big = bytes(MAX_FILE_SET_CHUNK_BYTES + 3 * 1024 * 1024 + 5, 3);
  const backing = new Uint8Array(big.byteLength + 64); backing.set(big, 32);
  const small = bytes(100, 9);
  const tiny = new Uint8Array(backing.buffer, 40, 10); // a small view whose backing buffer is still too large
  const body = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(backing.buffer, 32, big.byteLength)); c.enqueue(small); c.enqueue(new Uint8Array(0)); c.enqueue(tiny); c.close(); } });
  const reader = boundedChunks(body).getReader(), parts = [];
  for (;;) { const s = await reader.read(); if (s.done) break; parts.push(s.value); }
  for (const p of parts) assert.ok(p.buffer.byteLength <= MAX_FILE_SET_CHUNK_BYTES, "piece backing " + p.buffer.byteLength);
  assert.equal(parts.filter((p) => p === small).length, 1, "a chunk that already fits goes through untouched");
  assert.deepEqual(Buffer.concat(parts), Buffer.concat([big, small, tiny]));
});

test("a bounded body pulls one piece at a time and a cancel reaches the response", async () => {
  const { boundedChunks } = await import("../chat/models/image-files.mjs");
  let pulls = 0, cancelled = null;
  const body = new ReadableStream({ pull(c) { pulls++; c.enqueue(new Uint8Array(new ArrayBuffer(20 << 20))); }, cancel(r) { cancelled = r; } }, { highWaterMark: 0 });
  const reader = boundedChunks(body).getReader();
  await reader.read(); await reader.read();
  assert.equal(pulls, 1, "two 1 MiB pieces of one 20 MiB chunk need one network read");
  await reader.cancel("stop");
  assert.equal(cancelled, "stop");
});

test("the source's body goes through the bound, so an installer never sees an oversized chunk from it", async () => {
  const { MAX_FILE_SET_CHUNK_BYTES } = await import("../runtime/providers/file-set-installer.mjs");
  const whole = new Uint8Array(MAX_FILE_SET_CHUNK_BYTES * 2);
  const source = createHttpSource({ base: () => "https://m.test/", fetchImpl: async () => ({ ok: true, status: 200, headers: new Headers(), body: new ReadableStream({ start(c) { c.enqueue(whole); c.close(); } }) }) });
  const { body } = await source.open({ name: "f" });
  const r = body.getReader();
  for (;;) { const s = await r.read(); if (s.done) break; assert.ok(s.value.buffer.byteLength <= MAX_FILE_SET_CHUNK_BYTES); }
});

test("the source's copy of the installer's chunk limit is the installer's own", async () => {
  const { MAX_FILE_SET_CHUNK_BYTES } = await import("../runtime/providers/file-set-installer.mjs");
  const { CHUNK_LIMIT } = await import("../chat/models/image-files.mjs");
  assert.equal(CHUNK_LIMIT, MAX_FILE_SET_CHUNK_BYTES);
});
