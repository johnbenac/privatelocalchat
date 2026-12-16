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

// ---- release N+1: the words, the checks before drawing and the record a new picture keeps ----
import { pictureSentence, pictureAlt, honestyLine, LOOK_NOTE, pictureDetails, pictureCount, roomForPicture, checkDrawRequest, randomSeed, makePictureRecord } from "../chat/pictures/pictures-model.mjs";

test("a drawing request is checked against the engine's bounds before it is sent", () => {
  const ok = checkDrawRequest({ prompt: "  a red door  ", negative: " fog ", steps: 8, seed: 42, guidance: 7.5 });
  assert.deepEqual(ok, { ok: true, request: { prompt: "a red door", negative: "fog", steps: 8, seed: 42, guidance: 7.5 } });
  for (const [bad, words] of [[{ prompt: "  ", seed: 1 }, /Write what to draw/], [{ prompt: "x".repeat(1001), seed: 1 }, /the most is 1000/], [{ prompt: "a", negative: "x".repeat(1001), seed: 1 }, /leave out/],
    [{ prompt: "a", steps: 0, seed: 1 }, /Steps/], [{ prompt: "a", steps: 51, seed: 1 }, /Steps/], [{ prompt: "a", steps: 2.5, seed: 1 }, /Steps/], [{ prompt: "a", seed: -1 }, /seed/],
    [{ prompt: "a", seed: 2 ** 32 }, /seed/], [{ prompt: "a", seed: 1, guidance: 21 }, /Guidance/], [{ prompt: "a", seed: 1, guidance: NaN }, /Guidance/]]) {
    const r = checkDrawRequest(bad);
    assert.equal(r.ok, false, JSON.stringify(bad)); assert.match(r.message, words);
  }
  for (let i = 0; i < 50; i++) { const s = randomSeed(); assert.ok(Number.isInteger(s) && s >= 0 && s <= 4294967295); }
  assert.equal(randomSeed(() => -1), 4294967295);
});

test("a chat holds at most 40 pictures and nothing is deleted to make room", () => {
  const thread = { messages: [{ pictures: Array.from({ length: 8 }, (_, i) => ({ id: "p" + i, docId: "d" + i })) }, { content: "hi" }] };
  assert.equal(pictureCount(thread), 8);
  assert.deepEqual(roomForPicture(thread), { ok: true });
  const full = { messages: Array.from({ length: 5 }, () => thread.messages[0]) };
  const r = roomForPicture(full);
  assert.equal(r.ok, false); assert.match(r.message, /already holds 40 pictures/);
  assert.equal(pictureCount(full), 40, "counting does not change the chat");
});

test("the words say what happened, plainly, with no raw revision in the sentence", () => {
  const record = makePictureRecord({ id: "p1", docId: "d1", sha256: "a".repeat(64), bytes: 12345, width: 512, height: 512,
    request: { prompt: "A lighthouse", negative: "", steps: 8, seed: 7, guidance: 7.5 }, result: { sampler: "ddim-tiny-sd/1", seed: 7, steps: 8, vaeTileSize: 32 },
    model: { id: "tiny-sd", name: "Tiny SD", revision: "bcb34e5212345678901234567890" }, madeAt: 1765843200000, ms: 41234 });
  assert.equal(record.madeOn, "this device"); assert.equal(record.kind, "drawn"); assert.equal(record.mime, "image/png");
  assert.equal(record.seed, 7); assert.equal(record.sampler, "ddim-tiny-sd/1"); assert.equal(record.docId, "d1");
  assert.equal(pictureSentence(" A lighthouse "), "Drew a picture: A lighthouse");
  assert.equal(pictureAlt("A lighthouse"), "Picture drawn from your prompt: A lighthouse");
  const line = honestyLine(record);
  assert.equal(line, "Drawn on this device by Tiny SD from your prompt. Your prompt and picture were not sent anywhere.");
  assert.doesNotMatch(line, /bcb34e/);
  assert.equal(honestyLine({ ...record, madeOn: "an image service" }), "Drawn by an image service using Tiny SD. Your prompt and the picture size were sent there.");
  const details = Object.fromEntries(pictureDetails(record));
  assert.equal(details.Model, "Tiny SD, revision bcb34e521234");
  assert.equal(details.Seed, "7"); assert.equal(details.Time, "41.2 s"); assert.equal(details["Left out"], undefined, "an empty field is not listed");
  assert.match(LOOK_NOTE, /does not look at the picture/);
  for (const text of [line, pictureSentence("x"), pictureAlt("x"), LOOK_NOTE]) assert.doesNotMatch(text, /generat|render|image\b|WebGPU/i);
});

test("a drawn picture is never given to a language model: only the sentence that says what was drawn", async () => {
  const { messagesForInference } = await import("../conversation-messages.mjs");
  const rec = makePictureRecord({ id: "p1", docId: "d1", sha256: "b".repeat(64), bytes: 100, width: 512, height: 512, request: { prompt: "A red door", steps: 8, seed: 3, guidance: 7.5 }, model: { name: "Tiny SD" } });
  const thread = { messages: [{ id: "u", role: "user", content: "A red door" }, { id: "a", role: "assistant", content: pictureSentence("A red door"), model: "Tiny SD", pictures: [rec] }, { id: "u2", role: "user", content: "what colour was it?" }] };
  const out = messagesForInference(thread);
  assert.deepEqual(out, [{ role: "user", content: "A red door" }, { role: "assistant", content: "Drew a picture: A red door" }, { role: "user", content: "what colour was it?" }]);
  assert.doesNotMatch(JSON.stringify(out), /d1|image|pictures/);
});

test("the document a picture is kept in: a PNG data URL with its size and hash, in memory only for a temporary chat", async () => {
  const { pictureDocument } = await import("../chat/pictures/pictures-model.mjs");
  const bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 255]);
  const d = pictureDocument({ id: "d1", bytes, width: 512, height: 512, sha256: "c".repeat(64), addedAt: 5 });
  assert.deepEqual(d, { id: "d1", name: "Picture", kind: "picture", size: 10, addedAt: 5, dataUrl: "data:image/png;base64," + Buffer.from(bytes).toString("base64"), width: 512, height: 512, chars: 0, sha256: "c".repeat(64), mime: "image/png", temporary: false });
  assert.equal(pictureDocument({ id: "d2", bytes, width: 1, height: 1, sha256: "", temporary: 1 }).temporary, true);
  const big = new Uint8Array(200000).map((_, i) => i & 255);
  assert.equal(pictureDocument({ id: "d3", bytes: big, width: 1, height: 1, sha256: "" }).dataUrl, "data:image/png;base64," + Buffer.from(big).toString("base64"), "large pictures are encoded in slices, the same bytes");
});

test("Safari and the browsers on its engine are told drawing does not work there yet; Chrome, Edge and Firefox are not", async () => {
  const { webKitBrowser, SAFARI_LINE } = await import("../chat/pictures/pictures-model.mjs");
  const webkit = [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
  ];
  const other = [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/147.0.7727.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.0; rv:133.0) Gecko/20100101 Firefox/133.0",
    "",
  ];
  for (const ua of webkit) assert.equal(webKitBrowser(ua), true, ua);
  for (const ua of other) assert.equal(webKitBrowser(ua), false, ua);
  assert.match(SAFARI_LINE, /^Drawing is not available in Safari yet\./);
});
