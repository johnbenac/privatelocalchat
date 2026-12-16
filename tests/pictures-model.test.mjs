// T1596 release N: a build that reads picture records and keeps their documents, before any build writes one (docs/IMAGE-GENERATION-PLAN.md section 6).
import test from "node:test";
import assert from "node:assert/strict";
import { normalizePicture, normalizePictures, pictureDocIds, referencedDocIdsOf, PICTURE_LIMITS } from "../chat/pictures/pictures-model.mjs";
import { normalizeMessage, normalizeThread, validateHistory } from "../chat/threads.mjs";
import { portableThread } from "../chat/transfer/portable-threads.mjs";

const SHA = "a".repeat(64);
const record = (over = {}) => ({
  id: "pic-1", kind: "drawn", docId: "doc-1", sha256: SHA, mime: "image/png", bytes: 412345, width: 512, height: 512,
  prompt: "a lighthouse at dusk", negative: "", steps: 8, seed: 1234, guidance: 7.5, sampler: "ddim-tiny-sd/1", vaeTileSize: 0,
  model: { id: "tiny-sd", revision: "bcb34e52bbb548d5d4bbb3b210c9fa1cd248a9ed", name: "Tiny SD" }, madeOn: "this device", madeAt: 1765000000000, ms: 41000,
  ...over
});

test("a picture record keeps its fields and is cut to the engine's bounds", () => {
  const p = normalizePicture(record({ prompt: "x".repeat(5000), seed: -1, steps: 8.5, sha256: "not-a-hash" }));
  assert.equal(p.prompt.length, PICTURE_LIMITS.prompt);
  assert.equal(p.seed, undefined);
  assert.equal(p.steps, undefined);
  assert.equal(p.sha256, undefined);
  assert.deepEqual(normalizePicture(record()), record());
});

test("a record without an id or a document id is not a picture", () => {
  assert.equal(normalizePicture(record({ id: "" })), null);
  assert.equal(normalizePicture(record({ docId: 3 })), null);
  assert.equal(normalizePicture(null), null);
  assert.equal(normalizePicture([record()]), null);
});

test("fields a newer build adds to a record are kept, within bounds", () => {
  const p = normalizePicture(record({ upscaled: { by: 2 }, huge: "y".repeat(5000), __proto__: { polluted: true } }));
  assert.deepEqual(p.upscaled, { by: 2 });
  assert.equal(p.huge, undefined);
  assert.equal({}.polluted, undefined);
});

test("a message keeps at most the per-message number of pictures, each id once", () => {
  const list = Array.from({ length: 12 }, (_, i) => record({ id: "p" + i, docId: "d" + i }));
  list.push(record({ id: "p0", docId: "other" }));
  const out = normalizePictures(list);
  assert.equal(out.length, PICTURE_LIMITS.perMessage);
  assert.equal(new Set(out.map((p) => p.id)).size, out.length);
});

test("a saved message with pictures comes out of the thread model with them", () => {
  const m = normalizeMessage({ id: "m1", role: "assistant", content: "Drew a picture: a lighthouse at dusk", at: 1, pictures: [record(), { nonsense: true }] });
  assert.deepEqual(m.pictures, [record()]);
  const plain = normalizeMessage({ id: "m2", role: "assistant", content: "hi", at: 1, pictures: [{ nonsense: true }] });
  assert.equal("pictures" in plain, false);
  const t = normalizeThread({ id: "t1", messages: [m] });
  assert.deepEqual(t.messages[0].pictures, [record()]);
});

test("a chat history file round-trips the picture records", () => {
  const thread = normalizeThread({ id: "t1", title: "Drawing", messages: [
    { id: "u", role: "user", content: "a lighthouse at dusk", at: 1 },
    { id: "a", role: "assistant", content: "Drew a picture: a lighthouse at dusk", at: 2, pictures: [record()] }
  ] });
  const file = JSON.parse(JSON.stringify({ format: "plc-history/1", exportedAt: 3, threads: [thread] }));
  const back = validateHistory(file);
  const threads = back.threads ?? back;
  assert.deepEqual(threads[0].messages[1].pictures, [record()]);
});

test("a portable conversation (the rich backup) keeps the picture records, not only the known fields", () => {
  const thread = normalizeThread({ id: "t1", messages: [{ id: "a", role: "assistant", content: "Drew a picture", at: 2, pictures: [record()] }] });
  assert.deepEqual(portableThread(thread).messages[0].pictures, [record()]);
});

test("the documents of pictures count as used, so prune and the storage screen keep them", () => {
  const threads = [
    { messages: [{ attachments: [{ id: "att-1", name: "a.txt" }] }, { pictures: [record({ docId: "pic-doc" })] }] },
    { messages: [{ pictures: [{ docId: 7 }, null] }] },
    { messages: "broken" }
  ];
  assert.deepEqual(referencedDocIdsOf(threads), ["att-1", "pic-doc"]);
  assert.deepEqual(pictureDocIds({ pictures: [record({ docId: "x" })] }), ["x"]);
  assert.deepEqual(referencedDocIdsOf(null), []);
});
