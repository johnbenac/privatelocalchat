import test from "node:test";
import assert from "node:assert/strict";
import { languageRows, voiceRows, otherRows, stateLine, toggleAction, sizeText, approxSize, isStorageLimit, plainError, STORAGE_LIMIT_LINE } from "../chat/models/models-view.mjs";

const item = (label, ok, bytes = 0) => ({ info: { label, modelId: label, downloadBytes: 2e9, memory: { steadyBytes: 3e9 } }, install: { ok, bytesPresent: bytes } });
const base = () => ({ selection: { tier: "light" }, tiers: { light: item("Qwen3.5-2B", true, 2e9), granite: item("Granite", false) }, load: { state: "unloaded" }, busy: false, transfer: null, lastError: null });

test("chat model rows: downloaded, loaded, downloading, loading, failed", () => {
  let s = base(); let rows = languageRows(s);
  assert.deepEqual(rows.map((r) => [r.id, r.state, r.inUse]), [["light", "downloaded", true], ["granite", "none", false]]);
  s = { ...base(), load: { state: "ready", tier: "light" } }; assert.equal(languageRows(s)[0].state, "loaded");
  s = { ...base(), busy: "install", transfer: { bytesDone: 1, bytesTotal: 4 }, tiers: { light: item("Q", false) } }; const d = languageRows(s)[0]; assert.equal(d.state, "downloading"); assert.equal(d.progress, 0.25);
  s = { ...base(), busy: "load" }; assert.equal(languageRows(s)[0].state, "loading");
  s = { ...base(), lastError: { message: "no GPU" } }; assert.equal(languageRows(s)[0].state, "failed");
  assert.equal(languageRows(base(), { mode: "api" })[0].inUse, false, "with a connected provider no on-device model is in use");
});

test("the same words for the same state, with no cost words", () => {
  assert.equal(stateLine({ state: "none", sizeBytes: 28e6 }), "Not downloaded (28 MB)");
  assert.equal(stateLine({ state: "downloading", progress: 0.42 }), "Downloading 42%");
  assert.equal(stateLine({ state: "downloaded", bytesOnDevice: 28e6 }), "Downloaded (28 MB) · not in memory");
  assert.equal(stateLine({ state: "loaded" }), "In memory, ready");
  // Brand's wording (16 Dec 2026): what did not happen, then the reason as sentences; only a picker adds how to try again (Settings has a button)
  assert.equal(stateLine({ state: "failed", error: "boom." }), "Did not download. Boom.");
  assert.equal(stateLine({ state: "failed", failedStage: "load", error: "out of memory" }), "Did not load. Out of memory.");
  assert.equal(stateLine({ state: "failed", failedStage: "test" }), "Did not work on this device.");
  assert.equal(stateLine({ state: "failed", failedStage: "load", error: "out of memory" }, { picker: true }), "Did not load. Out of memory. Choose it to try again.");
  assert.doesNotMatch(stateLine({ state: "failed", error: "x" }, { picker: true }), /Failed|Tap/);
  for (const st of ["none", "downloading", "testing", "downloaded", "loading", "loaded", "busy", "failed"]) assert.doesNotMatch(stateLine({ state: st, sizeBytes: 1e6 }), /free|instant|light|fast/i);
  assert.equal(sizeText(2.1e9), "2.10 GB");
});

test("a click is a toggle for models and a plain selection for the system voice and providers", () => {
  const act = (kind, state, inUse = false) => toggleAction({ kind, state, inUse });
  assert.equal(act("language", "none"), "download"); assert.equal(act("voice", "downloading"), "cancel"); assert.equal(act("voice", "testing"), "cancel");
  assert.equal(act("language", "downloaded"), "load"); assert.equal(act("voice", "loaded"), "unload"); assert.equal(act("voice", "busy"), "unload");
  assert.equal(act("voice", "failed"), "retry"); assert.equal(act("language", "loading"), "wait");
  assert.equal(act("system", "ready"), "use"); assert.equal(act("system", "ready", true), "in-use"); assert.equal(act("provider", "ready"), "use");
});

test("voice rows: the system voice is not a model; downloaded voices show their memory state", () => {
  const snap = { voices: [
    { id: "os", label: "System voice", note: "Built into your device.", selected: false, state: "ready" },
    { id: "kitten", label: "Kitten", selected: true, state: "ready", memory: "loaded", size: 28e6, bytesOnDevice: 28e6, license: "Apache-2.0" },
    { id: "kokoro", label: "Kokoro", selected: false, state: "installing", progress: { done: 5, total: 10 }, size: 97e6 }] };
  const rows = voiceRows(snap);
  assert.equal(rows[0].kind, "system"); assert.equal(rows[1].state, "loaded"); assert.equal(rows[2].state, "downloading"); assert.equal(rows[2].progress, 0.5);
});

test("other models come from the memory manager, minus the chat model and the voice", () => {
  const rows = otherRows({ residents: [{ id: "chat-llm", label: "x", state: "loaded" }, { id: "voice", label: "y", state: "loaded" }, { id: "matching", kind: "embedding", label: "the embedding model", state: "unloaded", busy: false }] });
  assert.deepEqual(rows.map((r) => [r.id, r.label, r.state]), [["matching", "The embedding model", "downloaded"]]);
});

test("the image model is not listed as Downloaded while it is not in memory: its own row says whether its files are here", () => {
  const residents = [{ id: "image", kind: "image", label: "the image model", state: "unloaded", busy: false }, { id: "matching", kind: "embedding", label: "the embedding model", state: "unloaded", busy: false }];
  assert.deepEqual(otherRows({ residents }).map((r) => r.id), ["matching"]);
  assert.deepEqual(otherRows({ residents: [{ ...residents[0], state: "loaded" }] }).map((r) => [r.id, r.state]), [["image", "loaded"]]);
});

test("the check of saved files at start-up is not a download: no 'Downloading 0%' while it runs", () => {
  const s = { ...base(), busy: "inspect", transfer: { bytesDone: 0, bytesTotal: 1.2e9, phase: "inspect" } };
  const row = languageRows(s)[0];
  assert.equal(row.state, "downloaded", "the row keeps what is known about the files");
  assert.notEqual(row.state, "downloading");
  const r2 = languageRows({ ...base(), tiers: { light: item("Q", false) }, busy: "inspect", transfer: { bytesDone: 0, bytesTotal: 1e9, phase: "inspect" } })[0];
  assert.equal(r2.state, "none");
});

test("an estimate has no hundredths: about 10 GB, 1.6 GB, 2 GB, 350 MB", () => {
  assert.deepEqual([10e9, 1.6e9, 2.04e9, 3.5e8].map(approxSize), ["10 GB", "1.6 GB", "2 GB", "350 MB"]);
});

test("a download the browser refused for lack of room says so plainly, in every engine's words; other errors stay as they are", () => {
  for (const m of ["The operation failed because it would cause the application to exceed its storage quota.", "Failed to execute 'write' on 'FileSystemSyncAccessHandle': No space available for this operation",
    "The quota has been exceeded.", "QuotaExceededError: The current transaction exceeded its quota limitations."]) {
    assert.ok(isStorageLimit(m), m); assert.equal(plainError(m), STORAGE_LIMIT_LINE);
  }
  assert.equal(plainError("HTTP 404"), "HTTP 404");
  assert.equal(isStorageLimit(null), false);
  assert.match(STORAGE_LIMIT_LINE, /clear this site's data when it closes/);
});

test("a failed row knows what failed: the chat model's download or load, a voice's download or its test", async () => {
  const { languageRows, voiceRows } = await import("../chat/models/models-view.mjs");
  assert.equal(typeof languageRows, "function");
  const voice = (failedStage) => voiceRows({ voices: [{ id: "k", label: "Kokoro", state: "failed", failedStage, error: "no sound" }] })[0];
  assert.equal(voice("test").failedStage, "test");
  assert.equal(voice("download").failedStage, "download");
  assert.equal(voice(undefined).failedStage, "download");
  assert.equal(stateLine(voice("test")), "Did not work on this device. No sound.");
});

test("the chat model's failure is a download when the install or a repair failed, otherwise a load", () => {
  const row = (context) => languageRows({ ...base(), lastError: { context, message: "stopped" } })[0];
  assert.equal(row("install").failedStage, "download");
  assert.equal(row("repair").failedStage, "download");
  for (const c of ["load", "host", "engine", undefined]) assert.equal(row(c).failedStage, "load", String(c));
  assert.equal(stateLine(row("install")), "Did not download. Stopped.");
});

test("a chat model download the app knows is offline says it is waiting, not 0%", () => {
  const s = { ...base(), busy: "install", transfer: { bytesDone: 0, bytesTotal: 2e9 } };
  assert.equal(stateLine(languageRows(s)[0]), "Downloading 0%");
  const row = languageRows(s, { waiting: true })[0];
  assert.equal(row.state, "downloading");
  assert.equal(stateLine(row), "Waiting for the connection. The download goes on when you are back online.");
  assert.equal(languageRows(s, { waiting: true })[1].progressNote, null, "only the model being downloaded");
});
