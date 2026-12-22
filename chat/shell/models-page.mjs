// Settings > Models: every model the app can use, on one page, in one order, with one kind of row:
//   Language model (where replies run, the on-device chat models) · Ready for offline use · Connected provider · Voice · Speech input · Other models · Memory and storage.
// The rows come from chat/models/models-view.mjs (the same words the composer pickers use). Actions go through app.models (the chat model controller), the voice picker
// controller and the memory manager; nothing here reads or writes the legacy model form, which stays in the page, hidden, only because local-models.js still renders into it.

import { imageProvider } from "../provider/image-provider.mjs";
import { rowParts, renderRowText } from "./model-row.mjs";
import { buildOfflineSection } from "./offline-section.mjs";
import { siteLinks } from "../site/site-links.mjs";
import { appConfig } from "../../runtime/providers/app-config.mjs";
import { personalSource } from "../models/personal-sources.mjs";
import { sourceLabelAndHost } from "../models/source-notice.mjs";
import { speechInputRows, imageRows, discoveredRows, languageRows, withheldRows, withheldChoiceNote, voiceRows, otherRows, stateLine, toggleAction, ACTION_LABEL, sizeText, approxSize } from "../models/models-view.mjs";

export const UPDATED_BY_HOST_LINE = "This copy is updated by whoever hosts it.";

/** Whether Settings says who updates this copy: whenever the manifest names no site, so not on our own site. Deliberately not noticeApplies(): an operator's own model source still gets the line. */
export function updatedByHostLineApplies(raw = globalThis.SITE_LINKS) {
  try { return !siteLinks(raw).site; } catch { return true; }
}

export function buildModelsPage({ app, h, row, btn, moved, chooseVoice, voiceHint }) {
  const lm = () => app.models;
  // the page's own confirmation dialog (index.html), never the browser's
  const ask = (title, message, label) => (app.dialogs ? app.dialogs.confirm(title, message, label, { danger: true }) : Promise.resolve(false));
  const w = h("div", { class: "set-models" }, h("h2", { text: "Models" }));

  // The provider form (its element ids are used by the page's API code) moves into its own section below.
  const apiSettings = moved.providerSettings.querySelector("#apiSettings");
  if (apiSettings) apiSettings.remove();
  moved.providerSettings.remove();

  const rowEl = (vm, { controls = [], extraDesc = [] } = {}) =>
    h("div", { class: "set-row model-row", "data-model": vm.id, "data-kind": vm.kind, "data-state": vm.state }, renderRowText(h, rowParts(vm, extraDesc)), h("div", { class: "set-control" }, controls));

  // A card is redrawn on every change, many times a second while something downloads. When its rows and their buttons are the same as before, the rows
  // and their buttons are kept and only the rest is replaced: a button replaced mid-click loses the click, and a keyboard or screen reader user would lose
  // their place (and Cancel its focus) on every tick. The buttons' actions use only what does not change between ticks (a model's id and name).
  // `build` returns the card's new children; it runs after the old ones are measured, since it may move a kept element (a switch) into its new row.
  const shapeOf = (n) => n.tagName + "." + n.className + "#" + n.children.length + "[" + [...n.querySelectorAll("button")].map((b) => b.textContent + "|" + b.className + "|" + b.disabled).join(",") + "]";
  function patchCard(card, build) {
    const before = [...card.children].map(shapeOf), old = [...card.children];
    const nodes = build().filter(Boolean);
    if (old.length !== nodes.length || nodes.some((n, k) => shapeOf(n) !== before[k])) { card.replaceChildren(...nodes); return; }
    old.forEach((n, k) => {
      const next = nodes[k];
      if (!next.querySelector("button")) { n.replaceWith(next); return; }
      for (const a of n.getAttributeNames()) if (!next.hasAttribute(a)) n.removeAttribute(a);
      for (const a of next.getAttributeNames()) n.setAttribute(a, next.getAttribute(a));
      const kids = [...next.children];
      [...n.children].forEach((c, i) => { const m = kids[i]; if (!m.querySelector("button") || shapeOf(c) !== shapeOf(m)) c.replaceWith(m); });
    });
  }

  // ---------------------------------------------------------------- 1. Language model
  const langSection = h("section", { id: "languageModelSection", "aria-labelledby": "langHead" }, h("h3", { class: "set-sub", id: "langHead", text: "Language model" }),
    h("p", { class: "set-desc", text: "Writes the replies in your chats." }));
  const seg = h("div", { class: "set-seg", role: "group", "aria-label": "Where replies run", id: "replyModeSeg" });
  const segLocal = btn("On this device", () => { lm()?.setMode("local"); paintLanguage(); paintProvider(); });
  const segApi = btn("Connected provider", () => { lm()?.setMode("api"); paintLanguage(); paintProvider(); });
  seg.append(segLocal, segApi);
  const installed = h("div", { class: "set-card", id: "installedModels" });
  const langDetails = h("p", { class: "set-desc", id: "languageDetails" });
  const langStatus = h("div", { class: "set-note", id: "languageStatus", role: "status", "aria-live": "polite" });
  const langProgress = h("progress", { max: "1", id: "languageProgress", hidden: true, "aria-label": "Model download progress" });
  const readiness = h("ul", { class: "readiness", id: "modelReadiness", "aria-label": "Readiness of private chat on this device" },
    h("li", { "data-k": "downloaded", text: "Downloaded to this device" }), h("li", { "data-k": "loaded", text: "Loaded in memory, ready to answer" }), h("li", { "data-k": "offline", text: "Ready for offline use (app and model saved)" }));
  const gpuBox = h("div", { class: "gpu-help", id: "languageDeviceHelp", hidden: true });
  const hint = h("p", { class: "hint-text", id: "languageHint" });
  const reloadRow = h("div", { class: "set-note", hidden: true }, "The app has an update. ", btn("Save draft and reload", () => lm()?.reloadApp()));
  const diag = h("pre", { id: "languageDiagnostics" });
  const copyBtn = btn("Copy device details", async () => { const ok = await lm()?.copyDetails(); copyBtn.textContent = ok ? "Copied" : "Copy device details"; setTimeout(() => { copyBtn.textContent = "Copy device details"; }, 1500); });
  const details = h("details", { id: "advancedModels" }, h("summary", { text: "Details and repair" }),
    h("div", { class: "set-actions" },
      btn("Restart model engine", () => lm()?.restartEngine()),
      btn("Verify / repair", () => lm()?.repair()),
      btn("Remove this download", async () => { if (await ask("Remove this download?", "Your conversations will be kept. You can download the model again later.", "Remove")) lm()?.removeSelected(); }, "danger"),
      copyBtn),
    diag,
    // the Help sections for a stuck download and a load failure, drawn only when this copy has a Help page (chat/site/site-links.mjs)
    siteLinks().has("help") ? h("p", { class: "hint-text" }, "Trouble? ", h("a", { href: siteLinks().href("help", "stalled-download"), target: "_blank", rel: "noopener", text: "Download stuck" }), " · ", h("a", { href: siteLinks().href("help", "load-failure"), target: "_blank", rel: "noopener", text: "Load failure" })) : null);
  langSection.append(row("Where replies run", "On this device, or an outside provider you choose.", seg), installed, langDetails, langStatus, langProgress, readiness, gpuBox, hint, reloadRow, details);

  // Save model file: the installed file of a one-file model, checked and handed to the browser's download (chat/models/model-file-export.mjs). Only the outcome is shown; nothing is recorded.
  const saveStatus = h("p", { class: "set-note", id: "modelFileStatus", role: "status" });
  installed.after(saveStatus);
  let savingFile = false;
  const handOver = async (blob, name) => {
    const url = URL.createObjectURL(blob), link = h("a", { href: url, download: name });
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000); // the browser may ask the person before it starts reading
    await new Promise((resolve) => setTimeout(resolve, 500)); // some browsers drop a second download started at the same moment
  };
  async function saveFile(vm) {
    if (savingFile) return;
    savingFile = true; saveStatus.dataset.error = "false"; saveStatus.textContent = "Checking the file of " + vm.label + " before saving it…"; paintLanguage();
    try {
      const { names } = await lm().saveModelFile(vm.id, handOver);
      saveStatus.textContent = "Checked and handed to your browser to save: " + names.join(" and ") + ". " + (names.length > 1 ? "If the browser asks about more than one file, allow it, and keep the two together. " : "")
        + (lm().modelFile(vm.id)?.own ? "On another device, use Import private GGUF on this page." : "On another device, use Select local model files and then Install selected files on this page.");
    } catch (e) { saveStatus.dataset.error = "true"; saveStatus.textContent = e.message; }
    finally { savingFile = false; paintLanguage(); }
  }

  async function useAndLoad(vm) { const L = lm(); L.setMode("local"); await L.selectTier(vm.id); await L.ensureReady().catch(() => {}); }
  function languageActions(vm, L) {
    const controls = [];
    const act = toggleAction(vm), canRun = L.supported !== false;
    if (canRun && ACTION_LABEL[act]) {
      const run = { download: () => useAndLoad(vm), load: () => useAndLoad(vm), retry: () => useAndLoad(vm), cancel: () => L.cancelDownload(), unload: () => L.freeMemory().catch((e) => app.toast?.(e.message)) }[act];
      if (run) controls.push(btn(ACTION_LABEL[act], run, act === "unload" || act === "cancel" ? "" : "primary"));
    }
    if (!vm.inUse && vm.installed && canRun) controls.push(btn("Use", () => { L.setMode("local"); L.selectTier(vm.id); }));
    if (vm.installed && L.modelFile?.(vm.id)) { const save = btn("Save model file", () => saveFile(vm)); save.disabled = savingFile; controls.push(save); }
    if (vm.bytesOnDevice > 0 && vm.state !== "downloading") controls.push(btn("Remove", async () => { if (!await ask("Remove " + vm.label + "?", "It is deleted from this device. Your chats are kept, and you can download it again later.", "Remove")) return; try { await L.removeTier(vm.id); await L.inspectAll(); } catch (e) { app.toast?.(e.message); } paintLanguage(); }, "danger"));
    return controls;
  }
  let withheldChecked = false, savedChecked = false;
  function paintLanguage() {
    const L = lm();
    segLocal.setAttribute("aria-pressed", String(L?.mode === "local")); segApi.setAttribute("aria-pressed", String(L?.mode === "api"));
    if (!L || !L.state) { installed.replaceChildren(h("div", { class: "set-row" }, h("div", { class: "set-text" }, h("div", { class: "set-desc", text: "Checking this device…" })))); return; }
    const rows = languageRows(L.state, { mode: L.mode, hide: L.qualityAvailable === false ? ["default"] : [], waiting: Boolean(L.view?.waitingForConnection) });
    if (!withheldChecked && L.inspectWithheld && !L.state.busy) { withheldChecked = true; L.inspectWithheld().catch(() => {}); }
    if (!savedChecked && L.inspectUnchecked && !L.state.busy && document.body.classList.contains("settings-open")) { savedChecked = true; L.inspectUnchecked().catch(() => {}); }
    const gone = withheldChoiceNote(L.state);
    // a model this version no longer offers, still on this device: only to remove its files
    const left = withheldRows(L.state);
    const total = [...rows, ...left].reduce((n, r) => n + (r.bytesOnDevice || 0), 0);
    patchCard(installed, () => [
      gone ? h("div", { class: "set-note", role: "status", id: "withheldChoiceNote", text: gone }) : null,
      ...rows.map((vm) => rowEl(vm, { controls: languageActions(vm, L), extraDesc: [vm.installed ? L.modelFile?.(vm.id)?.licenceLine : ""] })),
      ...left.map((vm) => rowEl(vm, { controls: [btn("Remove", async () => { if (!await ask("Remove " + vm.label + "?", "It is deleted from this device. Your chats are kept. This model is not available in this version, so it cannot be downloaded again here.", "Remove")) return; try { await L.removeTier(vm.id); await L.inspectAll(); } catch (e) { app.toast?.(e.message); } }, "danger")] })),
      h("div", { class: "set-row" }, h("div", { class: "set-text" }, h("div", { class: "set-label", text: "Total on this device" }), h("div", { class: "set-desc", text: total < 1e5 ? "Nothing downloaded" : sizeText(total) })), h("div", { class: "set-control" })),
    ]);
    const v = L.view;
    langDetails.textContent = L.mode === "local" ? v.details : "";
    langStatus.textContent = L.mode === "local" ? v.status : "Replies come from your connected provider."; langStatus.dataset.error = String(v.statusError && L.mode === "local");
    langProgress.hidden = v.progress == null; if (v.progress != null) langProgress.value = v.progress;
    for (const li of readiness.children) { const yes = v.readiness[li.dataset.k]; li.classList.toggle("yes", yes); li.classList.toggle("no", !yes); li.setAttribute("aria-label", li.textContent + ": " + (yes ? "yes" : "not yet")); }
    readiness.hidden = L.mode !== "local";
    gpuBox.hidden = !v.gpuHelp || L.mode !== "local"; gpuBox.textContent = "";
    if (v.gpuHelp) { gpuBox.append(h("p", { class: "gpu-help-lead", text: v.gpuHelp.lead }), h("p", { class: "muted", text: "Things to try:" }), h("ol", {}, v.gpuHelp.steps.map((s) => h("li", { text: s })))); }
    details.hidden = L.mode !== "local";
    hint.textContent = L.mode === "local" ? v.setupHint : ""; reloadRow.hidden = !v.can.reload; diag.textContent = v.diagnostics;
  }
  window.addEventListener("local-model-state", () => { if (w.isConnected || document.body.classList.contains("settings-open")) { paintLanguage(); paintProvider(); } });

  // ---------------------------------------------------------------- 2. Connected provider
  const providerSection = h("section", { id: "providerSection", "aria-labelledby": "provHead" }, h("h3", { class: "set-sub", id: "provHead", text: "Connected provider" }));
  const provSwitch = h("div", { id: "providerSwitch" });
  providerSection.append(provSwitch);
  if (apiSettings) providerSection.append(apiSettings);
  // The picture service has its own choice and key. It never changes the chat provider.
  const imageEndpoint = h("input", { type: "url", autocomplete: "off", id: "imageEndpoint", spellcheck: "false" });
  const imageName = h("input", { type: "text", autocomplete: "off", id: "imageName", maxlength: 200, spellcheck: "false" });
  const imageKey = h("input", { type: "password", autocomplete: "off", id: "imageKey", maxlength: 4096 });
  const imageStatus = h("p", { class: "set-desc", role: "status", id: "imageServiceStatus" });
  const saveImage = btn("Save image service", () => updateService(true));
  const forgetImage = btn("Forget image service", () => updateService(false));
  const imageFields = h("div", { class: "set-card" },
    row("OpenAI-compatible base URL", "Include the API version, such as /v1.", imageEndpoint),
    row("Image model", "Use the name your service gives the model.", imageName),
    row("Image API key", "Enter a fresh key whenever you save.", imageKey),
    h("div", { class: "set-actions" }, saveImage, forgetImage));
  imageEndpoint.setAttribute("aria-label", "Image service base URL");
  imageName.setAttribute("aria-label", "Image model name");
  imageKey.setAttribute("aria-label", "Image API key");
  const imageSettings = h("details", { id: "imageService" },
    h("summary", { text: "Outside image service (optional)" }),
    h("p", { class: "set-desc", text: "Adds “Draw with a provider” to the + menu. Only that choice sends your prompt, picture size (512 × 512), model name and API key to the service. “Draw a picture” stays on this device." }),
    imageStatus, imageFields);
  providerSection.append(imageSettings);
  function refreshService() {
    const service = imageProvider.current();
    imageFields.hidden = !imageProvider.available();
    imageKey.value = "";
    imageEndpoint.value = service?.endpoint || "";
    imageName.value = service?.model || "";
    forgetImage.hidden = !service;
    imageStatus.textContent = imageFields.hidden
      ? "Turn on encryption in Settings > Security > App lock, unlock the app and select “Remember my API keys” to use an image service."
      : service ? (service.ready ? "Saved. " : "Enter the key again. ") + service.endpoint + " · " + service.model : "No image service saved.";
  }
  async function updateService(save) {
    saveImage.disabled = forgetImage.disabled = true;
    try {
      if (save) await imageProvider.save({ endpoint: imageEndpoint.value.trim(), model: imageName.value.trim(), key: imageKey.value.trim() });
      else await imageProvider.clear();
      refreshService();
    } catch (error) { imageStatus.textContent = error.message; }
    finally { imageKey.value = ""; saveImage.disabled = forgetImage.disabled = false; }
  }
  imageSettings.addEventListener("toggle", refreshService);
  w.addEventListener("shell-refresh", refreshService);
  w.addEventListener("shell-hide", () => { imageKey.value = ""; });
  refreshService();
  function paintProvider() {
    const L = lm(); provSwitch.textContent = "";
    if (L?.mode !== "api") provSwitch.append(row("Use a connected provider", "Replies come from a service you choose, with your own key. Nothing is sent until you do.", btn("Use a provider", () => { L?.setMode("api"); paintLanguage(); paintProvider(); })));
  }

  // ---------------------------------------------------------------- 3. Voice
  const voiceCard = h("div", { class: "set-card", id: "voiceCard" });
  const voiceSection = h("section", { id: "voiceSection", "aria-labelledby": "voiceHead" }, h("h3", { class: "set-sub", id: "voiceHead", text: "Voice" }),
    h("p", { class: "set-desc", text: "How replies are read aloud." }), voiceCard);
  let vctl = null, voffs = null;
  function paintVoice(snap) {
    if (!snap) { voiceCard.replaceChildren(row("Voice", "System voice (the one your device provides).", null)); return; }
    patchCard(voiceCard, () => voiceNodes(snap));
  }
  function voiceNodes(snap) {
    const out = [];
    if (snap.notice) out.push(h("div", { class: "set-note " + snap.notice.kind, role: "status", text: snap.notice.text }));
    for (const vm of voiceRows(snap)) {
      const controls = [];
      if (vm.kind === "system") { if (!vm.inUse) controls.push(btn("Use", () => vctl.select("os"))); }
      else {
        const act = toggleAction(vm);
        const run = { download: () => chooseVoice(vctl, vm.id, app.toast, { toggle: true }), retry: () => chooseVoice(vctl, vm.id, app.toast, { toggle: true }), load: () => vctl.load(vm.id), unload: () => vctl.release("person"), cancel: () => vctl.cancel(vm.id) }[act];
        if (run && ACTION_LABEL[act]) controls.push(btn(ACTION_LABEL[act], run, act === "download" || act === "load" || act === "retry" ? "primary" : ""));
        if (!vm.inUse && (vm.state === "downloaded" || vm.state === "loaded" || vm.state === "busy")) controls.push(btn("Use", () => vctl.select(vm.id)));
        if (vm.state === "downloaded" || vm.state === "loaded" || vm.state === "busy") {
          controls.push(btn("Hear a sample", () => vctl.hearSample(vm.id).catch((e) => app.toast?.(e.message))));
          controls.push(btn("Remove", async () => { if (await ask("Remove " + vm.label + "?", "It is deleted from this device. Reading aloud goes back to the system voice if it was in use. You can download it again any time.", "Remove")) vctl.remove(vm.id); }, "danger"));
        }
      }
      const extra = vm.kind === "system" ? [] : [vm.recommended ? "Recommended for this device" : vm.advice, vm.failures && vm.state !== "failed" ? "failed before: " + vm.failures.reason : ""];
      const el = rowEl(vm, { controls, extraDesc: extra });
      if (vm.kind === "system") el.querySelector(".set-desc").textContent = vm.note;
      out.push(el);
    }
    out.push(row("Total on this device", snap.totalBytes ? sizeText(snap.totalBytes) : "No voices downloaded", null));
    if (voiceHint) out.push(h("div", { class: "set-desc", text: voiceHint }));
    return out;
  }
  async function startVoice() { vctl = await app.loadVoice?.(); if (!vctl) { paintVoice(null); return; } voffs?.(); voffs = vctl.subscribe(paintVoice); paintVoice(vctl.snapshot()); vctl.advise(); }

  // ---------------------------------------------------------------- 3b. Speech input
  // How dictation and voice calls turn speech into text: the browser's own recogniser (the default; the browser may send audio to its speech service), or downloaded
  // Whisper on this device (the audio stays on the page). A chosen mode is never replaced by the other: if it cannot listen, the microphone buttons say why.
  const si = app.speechInput;
  const speechCard = h("div", { class: "set-card", id: "speechInputCard" });
  const speechSection = si ? h("section", { id: "speechInputSection", "aria-labelledby": "speechInputHead" }, h("h3", { class: "set-sub", id: "speechInputHead", text: "Speech input" }),
    h("p", { class: "set-desc", text: "How what you say becomes text, for dictation and voice calls. Only the one you choose is used; the other never steps in." }), speechCard) : null;
  const siBrowser = btn("Browser", () => si.setMode("browser")), siLocal = btn("On this device", () => si.setMode("local"));
  const siSeg = h("div", { class: "set-seg", role: "group", "aria-label": "How speech is recognised", id: "speechInputSeg" }, siBrowser, siLocal);
  function paintSpeechInput(snap) {
    if (!si || !snap) return;
    siBrowser.setAttribute("aria-pressed", String(snap.mode === "browser")); siLocal.setAttribute("aria-pressed", String(snap.mode === "local"));
    siLocal.disabled = !snap.localSupported;
    patchCard(speechCard, () => speechNodes(snap));
  }
  function speechNodes(snap) {
    const out = [];
    out.push(row("Recogniser", snap.mode === "local"
      ? "Downloaded Whisper on this device. The audio is recognised here and is not sent anywhere."
      : "The browser's own speech recognition" + (snap.browserAvailable ? ". It may send audio to its speech service (Apple's on an iPhone, Google's in Chrome)." : ", which this browser does not have. Dictation and voice calls are off unless you choose this device."), siSeg));
    if (snap.problem && snap.mode === "local") out.push(h("div", { class: "set-note", role: "status", text: snap.problem }));
    for (const vm of speechInputRows(snap)) {
      const controls = [];
      if (vm.state === "none" || vm.state === "failed") controls.push(btn(vm.state === "failed" ? "Try again" : "Download", () => si.download(), "primary"));
      else if (vm.state === "downloading") controls.push(btn("Cancel", () => si.cancel()));
      else if (vm.state === "downloaded") controls.push(btn("Remove", async () => { if (await ask("Remove speech recognition?", "The files are deleted from this device. If you chose recognition on this device, dictation and voice calls stop until you download them again.", "Remove")) si.remove(); }, "danger"));
      out.push(rowEl(vm, { controls, extraDesc: ["Loaded into memory only while it recognises, then released"] }));
    }
    if (!snap.localSupported) out.push(h("div", { class: "set-desc", text: "This browser cannot record and recognise speech on this device (it needs the microphone, audio processing and WebAssembly)." }));
    return out;
  }
  let sioff = null;
  function startSpeechInput() { if (!si) return; sioff?.(); sioff = si.subscribe((snap) => { if (speechCard.isConnected || w.isConnected) paintSpeechInput(snap); }); paintSpeechInput(si.snapshot()); void si.refresh(); }

  // ---------------------------------------------------------------- 4. Other models
  const otherCard = h("div", { class: "set-card", id: "otherModels" });
  // The image model (Tiny SD): choose it, download it, check it, remove it. Drawing and the memory manager's resident for it come later (T1595, T1596), so there is no Load here.
  const imageCard = h("div", { class: "set-card", id: "imageModel" });
  const otherSection = h("section", { id: "otherModelsSection", "aria-labelledby": "otherHead" }, h("h3", { class: "set-sub", id: "otherHead", text: "Other models" }),
    h("p", { class: "set-desc", text: "The model that draws pictures on this device, and the small models the app uses for Roberta and search." }), imageCard, otherCard);
  let imgCtl = null;
  const imageDone = (r) => { if (r?.started === false && r.reason === "no-storage") app.toast?.("This browser cannot save the model files."); };
  // The card is redrawn on every snapshot, many times a second while downloading. When the buttons stay the same it keeps the row and its
  // buttons and replaces only the text and the notes: a button replaced mid-click loses the click, and a keyboard or screen reader user
  // would lose their place on every tick. The buttons read the newest view-model when pressed (imageLatest), never the one they were drawn with.
  const imageLatest = new Map();
  let imageShape = "";
  const imageActions = (vm) => {
    const act = toggleAction(vm), out = [];
    if (act === "download" || act === "retry") out.push(act);
    if (act === "cancel") out.push("cancel");
    if (vm.installed && vm.state !== "downloading") out.push("check", "licence");
    if (vm.bytesOnDevice > 0 && vm.state !== "downloading") out.push("remove");
    return out;
  };
  const imageButton = (id, a) => {
    const vm = () => imageLatest.get(id);
    if (a === "download" || a === "retry") return btn(ACTION_LABEL[a], () => imgCtl.download().then(imageDone).catch((e) => app.toast?.(e.message)), "primary");
    if (a === "cancel") return btn("Cancel", () => imgCtl.cancel());
    if (a === "check") return btn("Check files", async () => { try { const r = await imgCtl.check(); app.toast?.(r.removed.length ? r.removed.length + " damaged file" + (r.removed.length > 1 ? "s were" : " was") + " removed. Download the rest again." : "All files match."); } catch (e) { app.toast?.(e.message); } });
    if (a === "licence") return btn("Read licence", async () => { const text = await imgCtl.readLicence().catch(() => null); if (text) app.dialogs?.alert?.(vm().label + " licence", text); });
    return btn("Remove", async () => {
      if (!await ask("Remove " + vm().label + "?", "It is deleted from this device (" + sizeText(vm().bytesOnDevice) + "). Your chats are kept, and you can download it again later.", "Remove")) return;
      try { const r = await imgCtl.remove(); app.toast?.("Removed. " + sizeText(r.freedBytes) + " freed."); } catch (e) { app.toast?.(e.message); }
    }, "danger");
  };
  const imageNotes = (vm, snap) => [
    ...vm.advisories.map((a) => h("div", { class: "set-note", "data-advisory": a.code, text: a.text })),
    h("p", { class: "hint-text", id: "imageLicenceNote", text: vm.label + " is licensed under " + vm.license + ". Its use restrictions apply to everyone who uses it. The licence text is saved beside the files." }),
    // append(null) would put the text "null" on the page
    ...(snap.removal ? [h("div", { class: "set-note", role: "status", id: "imageRemoved", text: "Removed. " + sizeText(snap.removal.freedBytes) + " freed." })] : []),
  ];
  function paintImage(snap) {
    if (!snap) { imageCard.textContent = ""; imageShape = ""; imageCard.hidden = true; return; }
    imageCard.hidden = false;
    const rows = imageRows(snap);
    imageLatest.clear(); for (const vm of rows) imageLatest.set(vm.id, vm);
    const shape = rows.map((vm) => vm.id + "=" + imageActions(vm).join(",")).join(";");
    const kept = [...imageCard.children].filter((n) => n.classList.contains("model-row"));
    if (shape === imageShape && kept.length === rows.length) {
      for (const n of [...imageCard.children]) if (!n.classList.contains("model-row")) n.remove();
      rows.forEach((vm, k) => {
        const row = kept[k];
        row.dataset.state = vm.state;
        row.firstElementChild.replaceWith(renderRowText(h, rowParts(vm, [])));
        row.after(...imageNotes(vm, snap));
      });
      return;
    }
    imageShape = shape;
    imageCard.textContent = "";
    for (const vm of rows) imageCard.append(rowEl(vm, { controls: imageActions(vm).map((a) => imageButton(vm.id, a)) }), ...imageNotes(vm, snap));
  }
  async function startImage() { imgCtl = await app.loadImageModel?.(); if (!imgCtl) { paintImage(null); return; } imgCtl.subscribe((s) => { if (imageCard.isConnected) paintImage(s); }); paintImage(imgCtl.snapshot()); }

  // ---------------------------------------------------------------- 4b. More models (opt-in, read from the model source's catalogue: chat/models/discovery-controller.mjs, docs/MODEL-DISCOVERY.md)
  // A separate list: these models are not part of the app, never replace a shipped one and are never chosen for you. A model is listed only after the person turns the list on. This version
  // downloads, checks and removes them, and loads a downloaded language model for the chat (Load, Unload).
  const moreCard = h("div", { class: "set-card", id: "moreModels" });
  const moreSection = h("section", { id: "moreModelsSection", "aria-labelledby": "moreHead" }, h("h3", { class: "set-sub", id: "moreHead", text: "More models" }),
    h("p", { class: "set-desc", text: "Models the model source offers that do not come with this app. The list is read from the source only when you turn it on. Each model is checked file by file against its own published list, and its licence is shown before you download it." }), moreCard);
  let disCtl = null;
  const DATE = (t) => { try { return new Date(t).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }); } catch { return ""; } };
  const disDone = (r) => { if (r?.started === false && r.reason === "no-storage") app.toast?.("This browser cannot save the model files."); else if (r?.started === false && r.reason === "licence") app.toast?.(r.error); else if (r?.started === false && r.reason === "busy") app.toast?.("Another model is downloading. Wait for it or cancel it first."); };
  const disUsed = (r) => { if (r?.started === false) app.toast?.(r.reason === "failed" ? "The model could not be loaded. " + (r.error || "") : "This model cannot be loaded here."); };
  function paintMore(snap) {
    moreCard.textContent = "";
    if (!snap) { moreSection.hidden = true; return; }
    moreSection.hidden = false;
    if (!snap.optIn) {
      moreCard.append(row("More models", "Off. Nothing is requested from the model source for this list until you turn it on.", btn("Show more models", () => disCtl.optIn().catch((e) => app.toast?.(e.message)), "primary")));
      return;
    }
    moreCard.append(row("More models", snap.status === "loading" ? "Reading the list…" : snap.stale ? "Showing the list saved on " + DATE(snap.savedAt) + "." : snap.savedAt ? "The list was read from the model source." : "",
      h("span", {}, btn("Refresh", () => disCtl.refresh()), btn("Hide and forget the list", () => disCtl.optOut()))));
    if (snap.message) moreCard.append(h("div", { class: "set-note", role: "status", id: "moreStatus", text: snap.message }));
    const rows = discoveredRows(snap);
    if (!rows.length && snap.status === "ready") moreCard.append(h("div", { class: "set-desc", id: "moreNone", text: "The model source lists no more models for this version." }));
    for (const vm of rows) {
      const controls = [], act = vm.unavailable ? "wait" : toggleAction(vm);
      if (act === "download" || act === "retry") controls.push(btn(ACTION_LABEL[act], () => disCtl.download(vm.id).then(disDone).catch((e) => app.toast?.(e.message)), "primary"));
      if (act === "load" && vm.canUse) controls.push(btn("Load", () => disCtl.use(vm.id).then(disUsed).catch((e) => app.toast?.(e.message)), "primary"));
      if (act === "unload") controls.push(btn("Unload", () => disCtl.unload(vm.id).catch((e) => app.toast?.(e.message))));
      if (act === "cancel") controls.push(btn("Cancel", () => disCtl.cancel(vm.id)));
      if (vm.installed && vm.state !== "downloading") {
        controls.push(btn("Check files", async () => { try { await disCtl.check(vm.id); app.toast?.("Files checked."); } catch (e) { app.toast?.(e.message); } }));
        controls.push(btn("Read licence", async () => { const text = await disCtl.readLicence(vm.id).catch(() => null); if (text) app.dialogs?.alert?.(vm.label + " licence", text); }));
      }
      if (vm.bytesOnDevice > 0 && vm.state !== "downloading") {
        controls.push(btn("Remove", async () => {
          if (!await ask("Remove " + vm.label + "?", "It is deleted from this device (" + sizeText(vm.bytesOnDevice) + "). Your chats are kept, and you can download it again later.", "Remove")) return;
          try { const r = await disCtl.remove(vm.id); app.toast?.("Removed. " + sizeText(r.freedBytes) + " freed."); } catch (e) { app.toast?.(e.message); }
        }, "danger"));
      }
      moreCard.append(rowEl(vm, { controls }));
      if (!vm.unavailable) for (const line of vm.fit) moreCard.append(h("div", { class: "set-note", "data-fit": "1", text: line }));
      if (vm.installed) moreCard.append(h("div", { class: "set-note", "data-more-note": "downloaded", text: vm.canUse ? "Downloaded and checked." + (vm.inUse ? " It is the model used for new replies." : " Load it to use it for new replies.") : "Downloaded and checked. This version cannot use it in a chat on this device." }));
    }
    if (snap.removal) moreCard.append(h("div", { class: "set-note", role: "status", id: "moreRemoved", text: "Removed. " + sizeText(snap.removal.freedBytes) + " freed." }));
  }
  async function startMore() { disCtl = await app.loadDiscovery?.(); if (!disCtl) { paintMore(null); return; } disCtl.subscribe((s) => { if (moreCard.isConnected) paintMore(s); }); paintMore(disCtl.snapshot()); if (disCtl.snapshot().optIn) void disCtl.refresh(); }

  // ---------------------------------------------------------------- 5. Memory and storage
  const memCard = h("div", { class: "set-card", id: "memoryCard" });
  const memSection = h("section", { id: "memorySection", "aria-labelledby": "memHead" }, h("h3", { class: "set-sub", id: "memHead", text: "Memory and storage" }), memCard);
  let mm = null;
  const MEM_WORDS = { unloaded: "Not in memory", loading: "Loading…", loaded: "In memory", unloading: "Unloading…", faulted: "Needs attention" };
  function paintMemory(snap) {
    memCard.textContent = "";
    const box = h("input", { type: "checkbox", id: "oneAtATime", "aria-label": "One model at a time" });
    box.checked = snap.policy === "one-at-a-time";
    box.addEventListener("change", () => mm.setPolicy(box.checked ? "one-at-a-time" : "keep"));
    memCard.append(row("One model at a time", "Free the other models from memory whenever one is in use, so it gets the whole device. Replies and reading start a little later because models load again when they are needed. Off: the app tries whatever you ask, even if the device runs short, and tells you what is happening.", box));
    if (snap.activity) memCard.append(h("div", { class: "set-note", role: "status", text: snap.activity.text }));
    for (const r of snap.residents) {
      const controls = [];
      if ((r.state === "loaded" || r.state === "faulted") && !r.busy) controls.push(btn("Unload", () => mm.unload(r.id)));
      // an estimate, so no hundredths; the image model's figure is one measurement
      const size = r.estimateBytes ? " · about " + approxSize(r.estimateBytes) + (r.kind === "image" ? " (measured on one computer)" : "") : "";
      memCard.append(row(r.label.charAt(0).toUpperCase() + r.label.slice(1), (r.busy && r.state === "loaded" ? "Working now" : MEM_WORDS[r.state] || r.state) + size, controls));
    }
    if (snap.residents.some((r) => (r.state === "loaded" || r.state === "faulted") && !r.busy)) memCard.append(row("Free all memory", "Unload every model that is not working right now. Downloads are kept.", btn("Unload all", () => mm.unloadAll())));
    memCard.append(row("Keep models on this device", "Ask the browser not to clear downloaded models when storage runs low.", btn("Keep models", () => lm()?.persist())),
      row("Storage and backups", "Where chats and models live on this device.", btn("Open", () => app.openStorage())));
  }
  function paintOther(snap) {
    otherCard.textContent = "";
    const rows = otherRows(snap);
    if (!rows.length) { otherCard.append(row("Matching model", "Not used yet in this session.", null)); return; }
    for (const vm of rows) {
      const loaded = vm.state === "loaded";
      otherCard.append(rowEl({ ...vm, inUse: false }, { controls: loaded ? [btn("Unload", () => mm.unload(vm.id))] : [] }));
    }
  }
  async function startMemory() { mm = await app.loadMemory?.(); if (!mm) return; const off = mm.subscribe((s) => { if (!memCard.isConnected && !w.isConnected) return; paintMemory(s); paintOther(s); }); void off; paintMemory(mm.snapshot()); paintOther(mm.snapshot()); }

  const { section: offlineSection, note: offlineNote } = buildOfflineSection({ app, h });
  // Where the model files come from (docs/APP-CONFIG.md): what is in use, and where whoever runs this copy sets it. Read-only: the choice is made in the copy's configuration.
  const cfg = appConfig(), src = cfg.activeSource();
  const sourceSection = src ? h("section", { id: "modelSourceSection", "aria-labelledby": "sourceHead" }, h("h3", { class: "set-sub", id: "sourceHead", text: "Model source" }),
    row("Operator model source", sourceLabelAndHost(cfg) + (cfg.isDefaultSource() ? "" : ", set by whoever runs this copy"), null),
    updatedByHostLineApplies() ? row("Updates", UPDATED_BY_HOST_LINE, null) : null,
    h("p", { class: "hint-text", text: "Every model and voice file is checked against its published size and SHA-256 before it is used, whichever source it comes from. The small model that matches memory is published under a path that names its content, and is not checked by the app. Whoever runs a copy sets the source in config/app-config.json." })) : null;
  if (sourceSection) {
    const list = h("div");
    const status = h("p", { role: "status", class: "hint-text" });
    const name = h("input", { required: true, maxlength: 80 });
    const address = h("input", { required: true, type: "url", maxlength: 2000 });
    const auth = h("input", { type: "checkbox" });
    const add = h("button", { type: "submit", class: "set-btn", text: "Add source" });
    const form = h("form", {},
      h("label", {}, "Source name", name),
      h("label", {}, "Source address", address),
      h("label", {}, auth, " Requires an API token"),
      add);
    const paint = () => {
      list.replaceChildren();
      const sources = lm()?.modelSources?.() ?? [];
      sources.forEach((source, index) => {
        const move = (direction) => save(() => ({ kind: "move", id: source.id, direction }));
        const token = source.credential ? h("input", {type:"password", autocomplete:"off", maxlength:4096, "aria-label":`Token for ${source.label}`}) : null;
        const saveToken = async (value) => {
          try {
            await lm().saveSourceCredential(source.id, value);
            token.value = "";
            status.textContent = value ? "Source token saved in the vault." : "Source token removed.";
          } catch (error) {
            status.textContent = error.message;
          }
        };
        list.append(row(source.label, index === 0 ? `Selected for language model downloads. ${source.base}` : source.base, h("div", {},
          token,
          token && h("button", {type:"button", text:"Save token", onclick:()=>{ if (token.value.trim()) void saveToken(token.value); }}),
          token && h("button", {type:"button", text:"Remove token", onclick:()=>saveToken("")}),
          h("button", { type: "button", text: "Test source", onclick: async (event) => {
            const button = event.currentTarget;
            button.disabled = true;
            status.textContent = "Checking a pinned model file…";
            try {
              const { bytes } = await lm().testModelSource(source);
              status.textContent = `Verified ${bytes} bytes by SHA-256 using a range request.`;
            } catch (error) {
              status.textContent = error.message;
            } finally {
              button.disabled = false;
            }
          } }),
          h("button", { type: "button", text: "Move up", disabled: index === 0, onclick: () => move(-1) }),
          h("button", { type: "button", text: "Move down", disabled: index === sources.length - 1, onclick: () => move(1) }),
          h("button", { type: "button", text: "Remove", onclick: () => save(() => ({ kind: "remove", id: source.id })) }))));
      });
    };
    let saving = false;
    async function save(makeEdit) {
      if (saving) return;
      saving = true;
      add.disabled = true;
      try {
        await lm().editModelSources(makeEdit());
        status.textContent = "Model sources saved.";
        paint();
        return true;
      } catch (error) {
        status.textContent = error.message;
        return false;
      } finally {
        saving = false;
        add.disabled = false;
      }
    }
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (await save(() => ({
        kind: "add",
        source: personalSource({ id: crypto.randomUUID(), label: name.value, base: address.value, credential:auth.checked }),
      }))) form.reset();
    });
    const chooseFiles = (label, attrs) => h("label", {}, label, h("input", {
      type:"file", ...attrs,
      onchange(event) {
        const input = event.currentTarget;
        if (!input.files.length) return;
        try {
          lm().selectSourceFiles(input.files);
          status.textContent = `Selected ${lm().selectedSourceFiles()} local files. Install the selected files next: the model they belong to is chosen for you.`;
        } catch (error) {
          status.textContent = error.message;
        } finally {
          input.value = "";
        }
      },
    }));
    const privateFile = h("input", {type:"file", accept:".gguf", "aria-label":"Private GGUF"});
    const descriptorFile = h("input", {type:"file", accept:".json", "aria-label":"Private model descriptor (optional)"});
    const exportDescriptor = lm()?.hasPrivateModel?.() ? h("button", {type:"button", text:"Export private model descriptor", onclick:async()=>{
      try {
        const descriptor = await lm().exportPrivateModelProfile();
        const url = URL.createObjectURL(new Blob([JSON.stringify(descriptor, null, 2)], {type:"application/json"}));
        const link = h("a", {href:url, download:"private-model-descriptor.json"});
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (error) {
        status.textContent = error.message;
      }
    }}) : null;
    const reload = h("button", {type:"button", text:"Reload to use private model", hidden:true, onclick:()=>lm().reloadApp()});
    const importGguf = h("button", {type:"button", text:"Import private GGUF", onclick:async event=>{
      const button = event.currentTarget;
      const file = privateFile.files[0];
      if (!file) { status.textContent = "Select a GGUF model file first."; return; }
      button.disabled = true;
      try {
        status.textContent = "Hashing and installing the private model…";
        await lm().importPrivateModel(file, descriptorFile.files[0]);
        privateFile.value = "";
        descriptorFile.value = "";
        status.textContent = "Private model saved. Reload to add it to the Models list.";
        reload.hidden = false;
      } catch (error) {
        status.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    }});
    const removeGguf = lm()?.hasPrivateModel?.() ? h("button", {type:"button", text:"Remove private GGUF", onclick:async event=>{
      const button = event.currentTarget;
      button.disabled = true;
      try {
        if (!await ask("Remove private GGUF?", "This deletes the installed model file from the browser. Your original file and chats stay on this device.", "Remove")) return;
        await lm().removePrivateModel();
        status.textContent = "Private model removed. Reload to update the Models list.";
        reload.textContent = "Reload Models list";
        reload.hidden = false;
      } catch (error) {
        status.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    }}) : null;
    const ownerFile = h("input", {type:"file", accept:".json", "aria-label":"Owner model descriptor"});
    const ownerSources = h("select", {"aria-label":"Owner model source"});
    const ownerPath = h("input", {type:"text", "aria-label":"Owner model artifact path"});
    const ownerTerms = h("div", {role:"status"});
    const acceptOwner = h("input", {type:"checkbox", disabled:true});
    let ownerPreview, ownerConfirmation;
    const installOwner = h("button", {type:"button", text:"Install owner model", disabled:true, onclick:async()=>{
      installOwner.disabled = true;
      try {
        if (!ownerConfirmation || ownerConfirmation.sourceId !== ownerSources.value ||
            ownerConfirmation.route !== ownerPath.value) throw new Error("Review the selected owner source and accept the terms again.");
        await lm().installOwnerModel(ownerFile.files[0], ownerConfirmation);
        status.textContent = "Owner model verified and saved.";
        reload.hidden = false;
      } catch (error) {
        status.textContent = error.message;
      } finally {
        installOwner.disabled = !ownerConfirmation;
      }
    }});
    const clearOwnerConfirmation = () => {
      ownerConfirmation = null;
      acceptOwner.checked = false;
      installOwner.disabled = true;
    };
    ownerSources.addEventListener("change", clearOwnerConfirmation);
    ownerPath.addEventListener("input", clearOwnerConfirmation);
    acceptOwner.addEventListener("change", () => {
      const source = lm().modelSources().find(entry => entry.id === ownerSources.value && entry.credential);
      if (!acceptOwner.checked || !ownerPreview || !source || !ownerPath.value) return clearOwnerConfirmation();
      ownerConfirmation = {sourceId:source.id, endpoint:source.base, route:ownerPath.value, acceptedTerms:ownerPreview.termsKey};
      installOwner.disabled = false;
    });
    ownerFile.addEventListener("change", async () => {
      const file = ownerFile.files[0];
      ownerPreview = null;
      clearOwnerConfirmation();
      acceptOwner.disabled = true;
      ownerTerms.replaceChildren();
      ownerSources.replaceChildren(...lm().modelSources().filter(source => source.credential).map(source =>
        h("option", {value:source.id, text:source.label})));
      if (!file) return;
      try {
        const preview = await lm().inspectOwnerModel(file);
        if (ownerFile.files[0] !== file) return;
        const {licence, ownerUrl, redistribution, acceptance, useRestrictions = []} = preview.manifest.descriptor.rights;
        ownerTerms.append(h("p", {text:licence}), h("p", {text:"Redistribution: " + redistribution}),
          h("a", {href:ownerUrl, text:"Model owner", target:"_blank", rel:"noopener noreferrer"}),
          h("p", {text:acceptance.summaryText}),
          ...useRestrictions.map(text => h("p", {text})),
          h("a", {href:acceptance.termsUrl, text:"Read the terms", target:"_blank", rel:"noopener noreferrer"}));
        ownerPreview = preview;
        acceptOwner.disabled = false;
      } catch (error) {
        if (ownerFile.files[0] === file) status.textContent = error.message;
      }
    });
    sourceSection.append(h("p", { class: "hint-text", text: "Language model downloads use the first personal source in this list. Remove all personal sources to use the operator’s source." }), list, form,
      chooseFiles("Select local model files", { multiple:true }),
      chooseFiles("Select a model folder", { webkitdirectory:true }),
      h("button", {type:"button", text:"Install selected files", onclick:async event=>{
        const button = event.currentTarget;
        button.disabled = true;
        try {
          status.textContent = "Verifying the selected files…";
          await lm().installSourceFiles();
          status.textContent = "Selected model files verified and installed.";
        } catch (error) {
          status.textContent = error.message;
        } finally {
          button.disabled = false;
        }
      }}),
      h("button", {type:"button", text:"Clear local selection", onclick:()=>{
        lm().selectSourceFiles(null);
        status.textContent = "Local selection cleared.";
      }}),
      h("div", {}, privateFile, descriptorFile, importGguf, exportDescriptor, removeGguf, reload),
      h("div", {}, ownerFile, ownerSources, ownerPath, ownerTerms,
        h("label", {}, acceptOwner, "I accept the owner’s terms"), installOwner), status);
    try { paint(); status.textContent = lm()?.privateModelIssue?.() ?? ""; } catch { status.textContent = "The saved model source list could not be read."; }
  }
  w.append(offlineNote, langSection, offlineSection, providerSection, voiceSection, ...(speechSection ? [speechSection] : []), otherSection, moreSection, memSection, sourceSection);
  paintLanguage(); paintProvider(); startVoice(); startSpeechInput(); startMemory(); startImage(); startMore();
  w.addEventListener("shell-refresh", () => { paintLanguage(); paintProvider(); if (si) { paintSpeechInput(si.snapshot()); void si.refresh(); } if (vctl) { paintVoice(vctl.snapshot()); vctl.advise(); } if (mm) { paintMemory(mm.snapshot()); paintOther(mm.snapshot()); } if (imgCtl) { imgCtl.refresh(); paintImage(imgCtl.snapshot()); } if (disCtl) { paintMore(disCtl.snapshot()); if (disCtl.snapshot().optIn) void disCtl.refresh(); } });
  return w;
}
