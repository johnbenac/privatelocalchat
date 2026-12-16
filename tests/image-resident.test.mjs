// The image model as a resident of the memory manager: both directions of "One model at a time", busy waits, a failed load offered the switch, the advisory size.
import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryManager } from "../runtime/memory-manager.mjs";
import { createImageResident, memoryNote, IMAGE_RESIDENT_ID } from "../chat/models/image-resident.mjs";
import { IMAGE_PEAK_NOTE } from "../runtime/providers/device-policy.mjs";

const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
const fakeChat = () => { const c = { st: "unloaded", busy: false, unloads: 0 }; return Object.assign(c, { state: () => c.st, isBusy: () => c.busy, unload: async () => { c.unloads++; c.st = "unloaded"; }, load() { c.st = "loaded"; } }); };
function setup({ policy = "one-at-a-time", loadEngine } = {}) {
  const memory = createMemoryManager({ storage: store(), wait: () => new Promise((r) => setImmediate(r)) });
  memory.setPolicy(policy);
  const chat = fakeChat();
  memory.register({ id: "chat-llm", kind: "chat", label: "the chat model", state: chat.state, isBusy: chat.isBusy, unload: chat.unload });
  const engine = { unloaded: 0, async unload() { this.unloaded++; } };
  const loads = { n: 0 };
  const offers = [];
  memory.offerFailure = (kind, what) => offers.push([kind, what]);
  const image = createImageResident({ memory, loadEngine: loadEngine || (async () => { loads.n++; return engine; }) });
  return { memory, chat, image, engine, loads, offers };
}

test("the resident is listed with the published peak as an advisory estimate", () => {
  const { memory, image } = setup();
  const r = memory.snapshot().residents.find((x) => x.id === IMAGE_RESIDENT_ID);
  assert.deepEqual([r.kind, r.state, r.busy, r.estimateBytes], ["image", "unloaded", false, IMAGE_PEAK_NOTE.peakBytes]);
  assert.equal(image.light().peakBytes, IMAGE_PEAK_NOTE.peakBytes);
  assert.match(memoryNote(), /Drawing needs a lot of memory. On one computer it peaked near 10 GB. Your device may need more or less./);
});

test("switch on: loading the image model unloads the chat model first, and says so", async () => {
  const { memory, chat, image } = setup(); chat.load();
  const seen = []; memory.subscribe((s) => s.activity && seen.push(s.activity.text));
  await image.load();
  assert.equal(chat.unloads, 1); assert.equal(image.state(), "loaded");
  assert.ok(seen.some((t) => /Unloading the chat model to make room for the image model/.test(t)), seen.join("|"));
});

test("switch on: using the chat model unloads the image model, and its files are not touched", async () => {
  const { memory, image, engine } = setup(); await image.load();
  const lease = await memory.acquire("chat-llm"); lease.release();
  assert.equal(image.state(), "unloaded"); assert.equal(engine.unloaded, 1);
});

test("switch off: nothing is unloaded either way and both stay in memory", async () => {
  const { memory, chat, image } = setup({ policy: "keep" }); chat.load();
  await image.load(); (await memory.acquire("chat-llm")).release();
  assert.equal(chat.unloads, 0); assert.equal(image.state(), "loaded");
});

test("a picture in progress is waited for, never unloaded under", async () => {
  const { memory, chat, image } = setup(); await image.load();
  let finish; const work = image.use(() => new Promise((r) => { finish = r; }));
  await new Promise((r) => setImmediate(r));
  assert.equal(image.isBusy(), true);
  assert.equal(await memory.unload(IMAGE_RESIDENT_ID), false, "the Unload button refuses a busy model");
  let got = false; const chatTurn = memory.acquire("chat-llm").then((l) => { got = true; l.release(); });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(got, false, "the chat model waits");
  assert.equal(image.state(), "loaded");
  finish("done"); assert.equal(await work, "done"); await chatTurn;
  assert.equal(image.state(), "unloaded"); assert.equal(chat.unloads, 0);
});

test("use() loads on demand and holds nothing after it ends (an unload then frees the engine)", async () => {
  const { memory, image, engine, loads } = setup({ policy: "keep" });
  await image.use(async (e) => assert.equal(e, engine)); await image.use(async () => {});
  assert.equal(loads.n, 1); assert.equal(image.isBusy(), false);
  assert.equal(await memory.unload(IMAGE_RESIDENT_ID), true); assert.equal(engine.unloaded, 1); assert.equal(image.state(), "unloaded");
});

test("a failed load is faulted, offered the switch and rethrown; the switch is never turned on for the person", async () => {
  const { memory, image, offers } = setup({ policy: "keep", loadEngine: async () => { throw new Error("out of memory"); } });
  await assert.rejects(image.use(async () => {}), /out of memory/);
  assert.equal(image.state(), "faulted"); assert.deepEqual(offers, [["image", "the image model"]]);
  assert.equal(memory.policy, "keep");
  assert.equal(image.isBusy(), false);
});

test("two uses at once load the engine once", async () => {
  const { image, loads } = setup({ policy: "keep" });
  await Promise.all([image.use(async () => {}), image.use(async () => {})]);
  assert.equal(loads.n, 1);
});
