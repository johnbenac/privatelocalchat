// One vocabulary for every model, whatever its kind (chat model, voice, embedding model, later image and OCR models). Pure functions: they turn what each
// part of the app knows into the same row shape, and say the same words for the same state, so the composer pickers and Settings can never disagree.
//
// A model is in one of these states (a failure is a message on the row, not a state of its own):
//   none (not downloaded) · downloading · testing · downloaded (on the device, not in memory) · loading · loaded (in memory, ready) · busy (loaded and working) · failed
// "In use" (the chosen model) is separate from "loaded". The system voice and connected providers are not models on this device: they have no download or memory state.

import { isDiscoveredTier } from "./discovery.mjs";

/** A download the browser refused because the site may keep no more (QuotaExceededError: every engine says "quota", Chrome's sync handle "No space available").
 * estimate() cannot warn of it: a browser set to clear a site's data when it closes (a setting, or an organisation's policy) still reports a large quota but keeps only
 * a few hundred megabytes (about 300 MB in Chrome). Brand's wording (16 Dec 2026). */
export const STORAGE_LIMIT_LINE = "The browser would not keep all the files for this site. The device may be short of space, or the browser may be set to clear this site's data when it closes (organisations often set this). Then it keeps only a few hundred megabytes, and nothing once it closes. Free some space, or ask whoever manages this browser to let this site keep its data.";
export const isStorageLimit = (text) => /quota|no space available/i.test(String(text || ""));
/** The plain sentence for a storage limit, else the text as it is. */
export const plainError = (text) => (isStorageLimit(text) ? STORAGE_LIMIT_LINE : text);

/** An estimate: whole gigabytes from 10 GB, one decimal below that, whole megabytes under 1 GB (no hundredths for a guess). */
export const approxSize = (n) => (n >= 1e10 ? Math.round(n / 1e9) + " GB" : n >= 1e9 ? (n / 1e9).toFixed(1).replace(/\.0$/, "") + " GB" : Math.max(1, Math.round((n || 0) / 1e6)) + " MB");
export const sizeText = (n) => (n >= 1e9 ? (n / 1e9).toFixed(2) + " GB" : n >= 1e6 ? (n / 1e6 < 10 ? (n / 1e6).toFixed(1) : Math.round(n / 1e6)) + " MB" : Math.max(1, Math.round((n || 0) / 1e3)) + " KB");

/** What a failed row says (Brand, 16 Dec 2026): what did not happen, then the reason as whole sentences in plain words. */
const FAILED_WORDS = { download: "Did not download.", load: "Did not load.", test: "Did not work on this device." };
const sentence = (text) => { const t = String(text).trim(); return t ? (t.charAt(0).toUpperCase() + t.slice(1)).replace(/[.\s]*$/, ".") : ""; };
export function failedLine(vm) {
  return [FAILED_WORDS[vm.failedStage] || FAILED_WORDS.download, vm.error ? sentence(vm.error) : ""].filter(Boolean).join(" ");
}

/** The one-line description of a model's state (no cost words: nothing is "free", "light" or "instant").
 * `picker`: the row is in a composer menu, where choosing the row is the only way to try again (Settings has a "Try again" button beside it). */
export function stateLine(vm, { picker = false } = {}) {
  switch (vm.state) {
    case "none": return vm.unavailable ? (vm.unavailableReason === "not-in-this-version" ? "Not available in this version" : "Not available in this browser") : "Not downloaded" + (vm.sizeBytes ? " (" + sizeText(vm.sizeBytes) + ")" : "");
    case "downloading": return vm.progressNote || (vm.progress != null ? "Downloading " + Math.round(vm.progress * 100) + "%" : "Downloading…");
    case "testing": return "Testing on this device…";
    case "downloaded": return "Downloaded" + (vm.bytesOnDevice || vm.sizeBytes ? " (" + sizeText(vm.bytesOnDevice || vm.sizeBytes) + ")" : "") + " · not in memory";
    case "loading": return "Loading into memory…";
    case "loaded": return "In memory, ready";
    case "busy": return "Working now";
    case "failed": return failedLine(vm) + (picker ? " Choose it to try again." : "");
    default: return "";
  }
}

/** What clicking the row does (the picker toggle), as a word for tooltips and for Settings buttons. */
export function toggleAction(vm) {
  if (vm.kind === "provider" || vm.kind === "system") return vm.inUse ? "in-use" : "use";
  if (vm.unavailable) return "wait";
  switch (vm.state) {
    case "none": return "download";
    case "downloading": case "testing": return "cancel";
    case "downloaded": return "load";
    case "loading": return "wait";
    case "loaded": case "busy": return "unload";
    case "failed": return "retry";
    default: return "wait";
  }
}
export const ACTION_LABEL = { download: "Download", cancel: "Cancel", load: "Load", unload: "Unload", retry: "Try again", use: "Use", wait: "", "in-use": "In use" };

// short descriptions of the on-device chat models (what the old model dropdown said after the dash)
export const TIER_NOTES = Object.freeze({ default: "", light: "smaller download", granite: "IBM, small download", mini: "IBM, tiny: for phones with little room", nano: "tiny: the smallest download" });

/** Chat-model rows from the model host's state (window.localModels.state). `notes`: tier -> short description.
 * `waiting`: the app knows it is offline while this download is wanted (window.localModels.view.waitingForConnection), so the row says so. */
export const WAITING_LINE = "Waiting for the connection. The download goes on when you are back online.";
export function languageRows(lmState, { mode = "local", notes = TIER_NOTES, hide = [], waiting = false } = {}) {
  if (!lmState) return [];
  const sel = lmState.selection?.tier;
  return Object.entries(lmState.tiers || {}).filter(([tier]) => !isDiscoveredTier(tier)).filter(([tier]) => !hide.includes(tier) || tier === sel).map(([tier, item]) => {
    const isSel = tier === sel, installed = item.install?.ok === true, present = item.install?.bytesPresent || 0;
    const loadedHere = lmState.load?.state === "ready" && lmState.load?.tier === tier;
    let state = installed ? "downloaded" : "none", progress = null;
    if (loadedHere) state = "loaded";
    // a download or a load only: the check of saved files at start-up is busy too (with a transfer of its own), and is neither
    else if (isSel && (lmState.busy === "install" || lmState.busy === "repair") && lmState.transfer) { state = "downloading"; progress = (lmState.transfer.bytesDone || 0) / Math.max(1, lmState.transfer.bytesTotal || 1); }
    else if (isSel && (lmState.busy === "load" || lmState.load?.state === "loading")) state = "loading";
    else if (isSel && lmState.busy === "install") state = "downloading";
    const failed = isSel && lmState.lastError && state !== "loaded" && !lmState.busy;
    const progressNote = isSel && waiting && state === "downloading" ? WAITING_LINE : null;
    return { id: tier, kind: "language", progressNote, label: item.info?.label || item.info?.modelId || tier, modelId: item.info?.modelId, note: notes[tier] || (item.info?.provenance === "user-supplied-unverified" ? item.info.strengths : ""),
      sizeBytes: item.info?.downloadBytes ?? null, memoryBytes: item.info?.memory?.steadyBytes ?? null, bytesOnDevice: present, installed, partial: present > 0 && !installed,
      inUse: mode === "local" && isSel, state: failed ? "failed" : state, progress, error: failed ? (lmState.lastError.message || String(lmState.lastError)) : null,
      // a download (install, repair) or a load into memory (load, the host, the engine) failed
      failedStage: failed ? (["install", "repair"].includes(lmState.lastError.context) ? "download" : "load") : null };
  });
}

/**
 * Models this version no longer offers (the host's `withheld`) that still have files on this device: shown only so the files can be removed. They are never offered,
 * downloaded, loaded or chosen. `[]` when nothing of them is on the device.
 */
export function withheldRows(lmState) {
  return Object.entries(lmState?.withheld || {}).map(([tier, item]) => {
    const present = item.install?.bytesPresent || 0;
    return { id: tier, kind: "language", withheld: true, label: item.info?.label || item.info?.modelId || tier, modelId: item.info?.modelId, note: "not available in this version",
      sizeBytes: null, memoryBytes: null, bytesOnDevice: present, installed: false, partial: false, inUse: false, state: present > 0 ? "downloaded" : "none", progress: null, error: null };
  }).filter((r) => r.bytesOnDevice > 0);
}

/** The plain sentence for a saved choice that names a model this version no longer offers (null when there is none). The starting model stands in; nothing switches to a provider. */
export function withheldChoiceNote(lmState) {
  const c = lmState?.withheldChoice; if (!c) return null;
  const now = lmState.tiers?.[lmState.selection?.tier]?.info?.label;
  return c.label + " is not available in this version. Your choice is kept." + (now ? " " + now + " is used for now: choose another model below." : " Choose another model below.");
}

/** Voice rows from the voice picker's snapshot (chat/voice/voice-choice.mjs). The system voice is a "system" row, not a model. */
export function voiceRows(snap) {
  if (!snap) return [];
  return snap.voices.map((v) => {
    if (v.id === "os") return { id: "os", kind: "system", label: v.label, note: v.note, inUse: v.selected, state: "ready" };
    let state = "none";
    if (v.state === "installing") state = "downloading"; else if (v.state === "testing") state = "testing"; else if (v.state === "failed") state = "failed";
    else if (v.state === "ready") state = v.memory === "loading" ? "loading" : v.memory === "speaking" ? "busy" : v.memory === "loaded" ? "loaded" : "downloaded";
    return { id: v.id, kind: "voice", label: v.label, note: v.note, license: v.license, sizeBytes: v.size, bytesOnDevice: v.bytesOnDevice, inUse: v.selected, state, failedStage: state === "failed" ? (v.failedStage === "test" ? "test" : "download") : null,
      progress: v.progress?.total ? v.progress.done / v.progress.total : null,
      progressNote: v.progress?.phase === "connecting" ? "Connecting to the download server…" : v.progress?.phase === "retry" ? "Connection problem, trying again" + (v.progress.attempt ? " (" + v.progress.attempt + ")" : "") + "…" : null, error: plainError(v.error), failures: v.failures, advice: v.advice, recommended: v.recommended };
  });
}

/** The speech recognition files (chat/voice/speech-input.mjs snapshot) as one row. "In use" only while the person chose recognition on this device. It sits in memory only while it recognises. */
export function speechInputRows(snap) {
  if (!snap?.localSupported && !snap?.local?.bytes) return [];
  const l = snap.local;
  return [{ id: "whisper-recognition", kind: "speech", label: l.label, note: l.source ? "from " + l.source : "", license: "", sizeBytes: l.megabytes ? l.megabytes * 1e6 : null, bytesOnDevice: l.bytes,
    inUse: snap.mode === "local", state: l.state, progress: l.progress, error: l.error, failedStage: l.state === "failed" ? "download" : null }];
}

/** Everything else the memory manager knows about (the embedding model, later image and OCR models), as read-only rows. */
// The image model has its own row (imageRows) that knows whether its files are here; its resident is registered before anything is downloaded, so it is
// listed here only while it is in memory (to offer Unload), never as "Downloaded" when it is not.
export function otherRows(memorySnap, skipIds = ["chat-llm", "voice"]) {
  return (memorySnap?.residents || []).filter((r) => !skipIds.includes(r.id) && !(r.kind === "image" && r.state === "unloaded")).map((r) => ({
    id: r.id, kind: r.kind, label: r.label.charAt(0).toUpperCase() + r.label.slice(1), state: r.busy && r.state === "loaded" ? "busy" : r.state === "unloaded" ? "downloaded" : r.state, failedStage: r.state === "failed" ? "load" : null, sizeBytes: null, inUse: false, memoryBytes: r.estimateBytes }));
}

// ---------------------------------------------------------------- the image model (Tiny SD, chat/models/image-model.mjs)
// The same states and words as every model. "Not available in this browser" is the one plain sentence for a browser without WebGPU; everything else about the device is advice
// shown beside the row and never stops a download. The peak figure is always "measured on one computer": the app has not measured the person's device.
// The advisory sentences below are Brand's wording (16 Dec 2026). No shader-f16 is not advice any more: canRun makes it "Not available in this browser", which the row says.
const PEAK_GB = (peakBytes) => Math.round((peakBytes || 10e9) / 1e9);
export function imageAdvisories(device) {
  if (!device) return [];
  if (device.reason === "no-webgpu") return [];
  return (device.advisory || []).map((a) => {
    switch (a.code) {
      case "phone": return { code: a.code, text: "On a phone this may be slow, or may not work." };
      case "software-adapter": return { code: a.code, text: "This browser has no graphics card to draw with, so a picture may take a very long time." };
      case "buffer-limit": return { code: a.code, text: "This device's graphics memory may be too small to draw, so it may not work." };
      case "memory-below-peak": return { code: a.code, text: "On one computer drawing peaked near " + PEAK_GB(a.peakBytes) + " GB. This device reports " + a.deviceMemoryGB + " GB, which may not be enough." };
      case "memory-unknown": return { code: a.code, text: "On one computer drawing peaked near " + PEAK_GB(a.peakBytes) + " GB. This browser does not say how much memory this device has." };
      default: return { code: a.code, text: "" };
    }
  }).filter((a) => a.text);
}

/** The image model's row from the controller's snapshot (chat/models/image-model.mjs). `[]` when there is none. */
export function imageRows(snap) {
  if (!snap) return [];
  const r = snap.recovery || {}, busy = snap.busy, t = snap.transfer;
  const waiting = ["pending", "checking", "waiting", "downloading", "retrying", "offline", "stalled", "another-tab"].includes(r.phase) && r.pending;
  const unavailable = snap.device?.ok === false || snap.filesAvailable === false;
  let state = snap.installed ? "downloaded" : "none", progress = null, progressNote = null, error = null;
  if (snap.installed) { state = snap.loadState === "ready" ? "loaded" : snap.loadState === "loading" ? "loading" : "downloaded"; }
  else if (busy === "install" || waiting) {
    state = "downloading";
    progress = t ? (t.bytesDone || 0) / Math.max(1, t.bytesTotal || 1) : null;
    if (r.phase === "offline") progressNote = WAITING_LINE;
    else if (r.phase === "another-tab") progressNote = "Another tab is downloading it.";
    else if (r.phase === "retrying") progressNote = r.reason === "stalled" ? "The download stalled, trying again…" : "Connection problem, trying again…";
    else if (r.phase === "pending" || r.phase === "checking" || r.phase === "waiting") progressNote = "Starting the download…";
  } else if (busy === "verify") { state = "downloading"; progressNote = "Checking the saved files…"; }
  else if (r.phase === "download-failed") { state = "failed"; error = plainError(r.detail) || null; } // "Did not download." already says what happened
  const partial = !snap.installed && snap.bytesOnDevice > 0;
  const note = [unavailable ? "" : "draws pictures on this device", partial && state !== "downloading" ? sizeText(snap.bytesOnDevice) + " of the files are kept" : ""].filter(Boolean).join(" · ");
  return [{ id: snap.ref, kind: "image", failedStage: state === "failed" ? "download" : null, label: snap.label, note, license: snap.licence, sizeBytes: snap.sizeBytes, bytesOnDevice: snap.bytesOnDevice, installed: snap.installed, partial,
    inUse: false, state, progress, progressNote, error, unavailable: unavailable && state === "none", unavailableReason: snap.device?.reason || (snap.filesAvailable === false ? "no-storage" : null),
    advisories: imageAdvisories(snap.device) }];
}

// ---------------------------------------------------------------- discovered models (the opt-in "More models" list, chat/models/discovery-controller.mjs, docs/MODEL-DISCOVERY.md)
// The same states and words as every model, plus "Not available in this version" for a record this version cannot offer (an engine, format, kind or setting it does not know, a newer
// engine version, a manifest that does not match its pin). They are never mixed into the shipped tiers, never chosen for you, never the default. A downloaded language model with `canUse` can be loaded from its row (the chat engine does it; see the doc).
const UNAVAILABLE_WORDS = Object.freeze({ "manifest-sha256": "its file list does not match the catalogue", "manifest-missing": "its file list could not be read", "capability-newer": "it needs a newer version of its engine" });
export function discoveredRows(snap) {
  if (!snap?.optIn) return [];
  return snap.rows.map((r) => {
    const t = r.transfer, downloading = r.state === "downloading";
    const unavailable = r.state === "unavailable" || r.status === "unavailable";
    const state = unavailable ? "none" : r.state;
    const note = [r.engine ? r.engine + " · " + r.format : "", unavailable && UNAVAILABLE_WORDS[r.code] ? UNAVAILABLE_WORDS[r.code] : "", r.partial && !downloading ? sizeText(r.bytesOnDevice) + " of the files are kept" : ""].filter(Boolean).join(" · ");
    return { id: r.key, kind: "discovered", label: r.label, note, license: r.licence, sizeBytes: r.sizeBytes, bytesOnDevice: r.bytesOnDevice, installed: r.installed, partial: Boolean(r.partial), inUse: Boolean(r.inUse), canUse: Boolean(r.canUse), state,
      progress: downloading && t ? (t.bytesDone || 0) / Math.max(1, t.bytesTotal || 1) : null, progressNote: r.busy === "verify" ? "Checking the saved files…" : null, error: r.error, unavailable,
      unavailableReason: unavailable ? "not-in-this-version" : null, fit: r.fit?.lines || [] };
  });
}
