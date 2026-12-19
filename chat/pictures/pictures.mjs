// Drawing a picture on this device (docs/IMAGE-GENERATION-PLAN.md): the Draw panel, the drawing in the chat (progress and a real Stop), the picture in its message with where it
// came from, and saving, drawing again, reusing the settings and deleting. It joins the page through window.plcApp, the shell registry (`plus` and `explore` entries) and the
// message decorators, like the conversation with a mind.
//
// A drawing is two messages: the prompt as the person's message, the picture as the answer. The answer's `content` says in words what was drawn ("Drew a picture: ..."), its
// `pictures` list holds the record (chat/pictures/pictures-model.mjs), and the bytes are a document of kind "picture" in plc-docs (sealed by the vault when it is on, kept in
// memory only for a temporary chat). Nothing here sends anything anywhere: the engine runs in a worker on this device (chat/pictures/picture-engine.mjs), under the memory
// manager's lease (chat/models/image-resident.mjs), and the model's files are the ones the person downloaded in Settings > Models.
import {
  PICTURE_LIMITS, pictureDocument, pictureSentence, pictureAlt, honestyLine, LOOK_NOTE, pictureDetails, roomForPicture, checkDrawRequest, randomSeed, makePictureRecord, SAFARI_LINE, UNFINISHED_TITLE, UNFINISHED_TEXT
} from "./pictures-model.mjs";
import { deriveTitle, hasDefaultTitle } from "../threads.mjs";
import { isStorageLimit, STORAGE_LIMIT_LINE } from "../models/models-view.mjs";

export const MEMORY_NOTE = "Drawing needs a lot of memory. On one computer it peaked near 10 GB. Your device may need more or less.";
export const LICENCE_LINE = "Shared under the CreativeML Open RAIL-M licence, which limits some uses.";
export const INTERRUPTED_LINE = "The drawing did not finish. The page may have been closed or reloaded, or the browser may have stopped it because it needed more memory. Nothing was saved. You can draw it again.";
const WHERE = "Drawing happens on this device. Your prompt and picture are not sent anywhere.";

const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
const sha256Of = async (bytes) => hex(await globalThis.crypto.subtle.digest("SHA-256", bytes));
/** How far a download has got: "412 MB of 1.09 GB" (the bytes of the file being fetched count as they arrive). */
const downloadedText = (snap) => { const total = snap.transfer?.bytesTotal || snap.sizeBytes || 0, done = snap.transfer?.bytesDone ?? Math.max(0, (snap.sizeBytes || 0) - (snap.remainingBytes || 0)); return (done > 0 ? sizeText(Math.min(done, total)) : "0 MB") + " of " + sizeText(total); };
const sizeText = (n) => (n >= 1e9 ? (n / 1e9).toFixed(2) + " GB" : n >= 1e6 ? Math.round(n / 1e6) + " MB" : Math.max(1, Math.round(n / 1e3)) + " KB");
const bytesOfDataUrl = (url) => { const raw = atob(String(url).slice(String(url).indexOf(",") + 1)); const out = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i); return out; };

export function createPictures({ app, messageDecorators, renderMessages, getThread, loadDocModules, forgetDocs, makeMessage, touch, STATUS, el, showToast, confirmDialog, openDialog, loadEngineModule, doc = globalThis.document }) {
  let active = null;            // { threadId, messageId, controller, line }  the one drawing in progress
  const dataCache = new Map();  // docId -> Promise<{ url } | { error }>   (checked bytes as an object URL for the open page)

  // ---- the engine, through the memory manager ----------------------------------------------------------------------------------------------------------------------------------
  async function imageModel() {
    const ctl = await app.loadImageModel();
    if (!ctl) throw Object.assign(new Error("The image model could not start in this browser."), { code: "no-model" });
    if (!ctl.__engineSet) {
      ctl.resident.setEngineLoader(async () => {
        if (typeof ctl.testEngine === "function") return ctl.testEngine();   // development builds only: a fixture engine for browser tests
        const { openPictureEngine } = await loadEngineModule();
        return openPictureEngine({ onProgress: () => {} });
      });
      ctl.__engineSet = true;
    }
    return ctl;
  }

  // ---- the panel -----------------------------------------------------------------------------------------------------------------------------------------------------------------
  const field = (label, input, note) => { const w = el("div", "draw-field"); const l = el("label", null, label); l.htmlFor = input.id; w.append(l, input); if (note) w.append(el("p", "muted", note)); return w; };
  const input = (id, type, value, attrs = {}) => { const i = el(type === "textarea" ? "textarea" : "input"); i.id = id; if (type !== "textarea") i.type = type; i.value = value ?? ""; for (const [k, v] of Object.entries(attrs)) i.setAttribute(k, v); return i; };

  async function openDraw(preset = {}) {
    const thread = app.currentThread();
    if (thread?.mind) { showToast("Pictures cannot be drawn in a conversation with a mind."); return; }
    let ctl = null; try { ctl = await app.loadImageModel(); } catch { ctl = null; }
    const body = el("div", "draw-panel");
    const status = el("p", "muted"); status.setAttribute("role", "status");
    const prompt = input("drawPrompt", "textarea", preset.prompt || "", { maxlength: String(PICTURE_LIMITS.prompt), rows: "3", placeholder: "Describe the picture, for example: a lighthouse on a cliff at dusk" });
    const count = el("p", "muted draw-count");
    const recount = () => { count.textContent = prompt.value.length + " of " + PICTURE_LIMITS.prompt + " characters"; };
    prompt.addEventListener("input", recount); recount();
    const negative = input("drawNegative", "textarea", preset.negative || "", { maxlength: String(PICTURE_LIMITS.prompt), rows: "2" });
    const steps = input("drawSteps", "number", String(preset.steps ?? 8), { min: "1", max: "50", step: "1" });
    const seed = input("drawSeed", "text", preset.seed != null ? String(preset.seed) : "", { inputmode: "numeric", placeholder: "Random" });
    const guidance = input("drawGuidance", "number", String(preset.guidance ?? 7.5), { min: "0", max: "20", step: "0.5" });
    const options = el("details", "draw-options"); options.append(el("summary", null, "Options"),
      field("Leave out", negative, "Things the picture should not have."), field("Steps", steps, "More steps take longer."),
      field("Seed", seed, "The same prompt, settings and seed draw the same picture. Leave it empty for a new one each time."), field("Guidance", guidance, "How closely the picture follows the prompt."));
    if (preset.negative || preset.seed != null || (preset.steps && preset.steps !== 8) || (preset.guidance != null && preset.guidance !== 7.5)) options.open = true;
    const where = el("p", "muted", WHERE);
    const memory = el("p", "muted", MEMORY_NOTE);
    const licence = el("p", "muted"); licence.append(LICENCE_LINE + " ");
    const read = el("button", "link-btn", "Read the licence"); read.type = "button";
    read.addEventListener("click", async () => {
      const text = await ctl?.readLicence?.().catch(() => null);
      openDialog({ title: "Tiny SD licence", content: el("pre", "licence-text", text || "The licence is saved beside the model when it is downloaded. Download the model to read it here."), actions: [{ label: "Close", primary: true }] });
    });
    licence.append(read);
    body.append(field("What to draw", prompt), count, options, where, memory, licence, status);

    // what the panel says and allows follows the model while the panel is open: a download that finishes, or is removed in another tab, changes it at once
    let ready = false, handle = null, unsubscribe = () => {};
    const buttonOf = (label) => handle && [...handle.root.querySelectorAll(".dialog-actions button")].find((b) => b.textContent === label);
    const refresh = () => {
      if (handle && !handle.root.isConnected) { unsubscribe(); return; }
      const snap = ctl?.snapshot?.() || null;
      // no WebGPU, WebGPU without 16-bit shader numbers, or Safari (canRun in chat/models/image-model.mjs): nothing is offered to download or draw
      const cannot = snap?.device?.ok === false;
      ready = Boolean(snap?.installed) && !cannot;
      let line = "";
      if (snap?.device?.reason === "safari") line = SAFARI_LINE;
      else if (!ctl || cannot) line = "On-device images are not available in this browser.";
      else if (!snap?.installed && !snap?.busy && snap?.recovery?.phase === "download-failed") line = isStorageLimit(snap.recovery.detail) ? STORAGE_LIMIT_LINE
        : "The download did not finish. Choose Download the model to go on from the files already saved."; // the browser's own words (codes, exceptions) stay in Settings > Models
      else if (!snap?.installed) line = snap?.busy ? "Tiny SD is downloading: " + downloadedText(snap) + ". You can draw when it has finished."
        : "Tiny SD is not on this device yet. Download the model while you are online (" + (snap ? sizeText(snap.sizeBytes) : "about 1.1 GB") + ").";
      else if (snap?.device?.advisory?.some((x) => x.reason === "phone" || x.code === "phone")) line = "On a phone this may be slow, or may not work.";
      if (!status.dataset.problem) status.textContent = line;
      const draw = buttonOf("Draw"); if (draw) draw.disabled = !ready;
      const get = buttonOf("Download the model"); if (get) get.hidden = !ctl || Boolean(snap?.installed) || cannot || Boolean(snap?.busy);
      const halt = buttonOf("Stop the download"); if (halt) halt.hidden = !ctl || !snap?.busy || Boolean(snap?.installed);
    };
    const actions = [];
    // files already checked are kept when it stops, so a later Download goes on from them
    if (ctl) actions.push({ label: "Stop the download", close: false, run: async () => { ctl.cancel(); showToast("The download stopped. The files already saved are kept."); refresh(); } });
    if (ctl) actions.push({ label: "Download the model", close: false, run: async () => { const r = await ctl.download(); if (r?.started) showToast("Tiny SD is downloading. Settings > Models shows how far it has got."); refresh(); } });
    actions.push({ label: "Cancel" });
    // the panel stays open while what was written cannot be drawn, and says why
    actions.push({ label: "Draw", primary: true, close: false, run: async (h) => {
      if (!ready) return;
      const seedText = seed.value.trim();
      const checked = checkDrawRequest({ prompt: prompt.value, negative: negative.value, steps: Number(steps.value), seed: seedText === "" ? randomSeed() : Number(seedText), guidance: Number(guidance.value) });
      if (!checked.ok) { status.dataset.problem = "1"; status.textContent = checked.message; prompt.focus(); return; }
      unsubscribe(); h.close();
      void draw(checked.request);
    } });
    prompt.addEventListener("input", () => { if (status.dataset.problem) { delete status.dataset.problem; refresh(); } });
    handle = openDialog({ title: "Draw a picture", content: body, actions });
    if (ctl?.subscribe) unsubscribe = ctl.subscribe(() => refresh());
    refresh();
    // the drawing program (about 29 MB, served by this app) is fetched once while online, so a later drawing works offline; the saved copy keeps what was fetched
    if (ready && globalThis.navigator?.onLine !== false) void loadEngineModule().then((m) => m.warmRuntime?.()).catch(() => {});
    prompt.focus();
  }

  // ---- drawing -------------------------------------------------------------------------------------------------------------------------------------------------------------------
  async function draw(request) {
    if (active) { showToast("A picture is being drawn. Wait for it, or stop it first."); return; }
    // a drawing the browser ended (it left its marker behind) is not repeated unasked: say so and ask (docs/PREPARE-DEVICE.md)
    const marker = (await imageModel().catch(() => null))?.drawMarker || null;
    let attempt = null;
    if (marker) {
      let pending = null; try { pending = await marker.pending(); } catch { pending = null; }
      if (pending !== null && !await confirmDialog(UNFINISHED_TITLE, UNFINISHED_TEXT, "Try again")) return;
      const begun = await marker.begin({ approvedAttempt: pending }).catch(() => null);
      if (begun && !begun.ok) { showToast("A drawing started in another tab. Try again when it has finished."); return; }
      attempt = begun?.attempt || null;
    }
    try { await drawNow(request); }
    finally { if (attempt) await marker.complete(attempt).catch(() => {}); }
  }
  async function drawNow(request) {
    let thread = app.currentThread();
    if (!thread) { const id = app.createThread(); thread = getThread(id); app.selectThread(id); }
    const room = roomForPicture(thread);
    if (!room.ok) { showToast(room.message, 9000); return; }
    const userMessage = makeMessage("user", request.prompt);
    // a chat that begins with a drawing is named after its prompt, as one that begins with a message is (chat/core/sender.mjs)
    const titleBefore = thread.title;
    const derived = thread.messages.every((m) => m.role !== "user") && hasDefaultTitle(thread) ? deriveTitle(request.prompt) || null : null;
    if (derived) thread.title = derived;
    thread.messages.push(userMessage); touch(thread);
    const showTitle = () => { const input = doc.getElementById("threadTitleInput"); if (input && app.currentThreadId() === thread.id) input.value = thread.title || ""; };
    showTitle();
    const saved = await app.persistThreads(thread.id, "Your prompt was not saved, so nothing was drawn");
    if (!saved.saved && !saved.unknown) {
      const i = thread.messages.indexOf(userMessage); if (i >= 0) thread.messages.splice(i, 1);
      if (derived && thread.title === derived) { thread.title = titleBefore; showTitle(); }
      renderMessages(thread); app.renderThreadList(); return;
    }
    const answer = makeMessage("assistant", "Drawing a picture…", { status: STATUS.STREAMING, model: "Tiny SD" });
    thread.messages.push(answer);
    const controller = new AbortController();
    active = { threadId: thread.id, messageId: answer.id, controller, line: "Preparing the model" };
    app.renderThreadList(); renderMessages(thread); watchLive(true);
    const started = performance.now();
    const say = (line) => { if (!active) return; active.line = line; const node = doc.querySelector(`[data-drawing="${answer.id}"] .draw-progress`); if (node) node.textContent = line; };
    let docId = null;
    try {
      // the answer is saved before the drawing starts, so a page that is closed or stopped by the browser mid-drawing (Safari ends a tab that uses too much memory)
      // leaves a drawing that a later start marks interrupted, not a prompt with no answer
      await app.persistThreads(thread.id, "The chat was not saved");
      const ctl = await imageModel();
      const room = await makingRoom();
      if (room) say(room);
      const out = await ctl.resident.use((engine) => engine.draw(request, {
        signal: controller.signal,
        onProgress: (p) => { if (Number.isInteger(p?.completed) && Number.isInteger(p?.total)) say(`Step ${p.completed} of ${p.total}`); else if (p?.stage) say("Preparing the model"); },
      }), { signal: controller.signal });
      controller.signal.throwIfAborted();
      const bytes = out.bytes;
      if (bytes.length > PICTURE_LIMITS.bytes) throw Object.assign(new Error("The picture is larger than a picture can be here."), { code: "too-large" });
      const sha256 = await sha256Of(bytes);
      docId = globalThis.crypto.randomUUID();
      const { store } = await loadDocModules();
      await store.put(pictureDocument({ id: docId, bytes, width: out.width, height: out.height, sha256, temporary: thread.temporary }));
      const ms = Math.round(performance.now() - started);
      const record = makePictureRecord({ id: globalThis.crypto.randomUUID(), docId, sha256, bytes: bytes.length, width: out.width, height: out.height, request, result: out.result,
        model: { id: "tiny-sd", name: "Tiny SD", revision: ctl.manifest?.descriptor?.resource?.revision }, madeAt: Date.now(), ms });
      answer.content = pictureSentence(request.prompt);
      answer.pictures = [record];
      delete answer.status;
      touch(thread);
      active = null;
      const outcome = await app.persistThreads(thread.id, "The picture was not saved");
      if (!outcome.saved && !outcome.unknown) {
        delete answer.pictures; answer.content = "The picture was drawn, but it could not be saved, so it was not kept."; answer.status = STATUS.FAILED;
        await forgetDocs([docId]);
      }
    } catch (error) {
      if (docId) { try { const { store } = await loadDocModules(); await store.remove(docId); } catch { /* start-up prune removes it */ } }
      const stopped = controller.signal.aborted || error?.code === "invoke-aborted" || error?.name === "AbortError";
      const { explainEngineError } = await loadEngineModule().catch(() => ({ explainEngineError: () => "The picture could not be drawn. Try again." }));
      answer.content = stopped ? "Stopped. Nothing was kept." : explainEngineError(error);
      answer.status = stopped ? STATUS.STOPPED : STATUS.FAILED;
      if (!stopped) answer.error = String(error?.message || error).slice(0, 300);
      active = null;
      await app.persistThreads(thread.id, "The chat was not saved");
    } finally {
      active = null; watchLive(false);
      if (app.currentThreadId() === thread.id) renderMessages(thread);
      app.renderThreadList();
    }
  }
  function stop() { active?.controller.abort(); }
  // with "One model at a time" on, what will be unloaded first, in a sentence (Brand's wording); nothing when nothing has to go
  async function makingRoom() {
    try {
      const mm = await app.loadMemory();
      const snap = mm?.snapshot?.();
      if (snap?.policy !== "one-at-a-time") return null;
      const going = snap.residents.filter((r) => r.id !== "image" && (r.state === "loaded" || r.state === "ready")).map((r) => r.label);
      return going.length ? `Making room: unloading ${going.join(" and ")} to draw. You can chat again after it draws.` : null;
    } catch { return null; }
  }

  // ---- showing a picture ---------------------------------------------------------------------------------------------------------------------------------------------------------
  function picturePromise(record) {
    if (!dataCache.has(record.docId)) dataCache.set(record.docId, (async () => {
      const { store } = await loadDocModules();
      const d = await store.get(record.docId);
      if (!d?.dataUrl) return { error: "This picture is not in this browser. Prompt: " + (record.prompt || "") };
      const bytes = bytesOfDataUrl(d.dataUrl);
      if (record.sha256 && await sha256Of(bytes) !== record.sha256) return { error: "This picture could not be read." };
      return { url: URL.createObjectURL(new Blob([bytes], { type: "image/png" })), bytes };
    })().catch(() => ({ error: "This picture could not be read." })));
    return dataCache.get(record.docId);
  }

  // the progress line and Stop, on the drawing's bubble: the page does not decorate a message while it is being written, so the box is put on the bubble whenever the
  // list is drawn again (a thread switch and back, a reply elsewhere) while the drawing lasts
  let watcher = null;
  function mountLive() {
    if (!active) return;
    const node = doc.querySelector(`#messages .message[data-id="${active.messageId}"]`);
    if (!node || node.querySelector(".draw-live")) return;
    const box = el("div", "draw-live"); box.dataset.drawing = active.messageId;
    const line = el("p", "draw-progress", active.line); line.setAttribute("role", "status"); line.setAttribute("aria-live", "polite");
    const stopBtn = el("button", "secondary", "Stop"); stopBtn.type = "button"; stopBtn.addEventListener("click", stop);
    box.append(line, stopBtn); node.append(box);
    node.classList.add("drawing"); // nothing is being typed: no reply cursor (chat.css)
    if (doc.activeElement === doc.body || !doc.activeElement) stopBtn.focus();
  }
  function watchLive(on) {
    watcher?.disconnect(); watcher = null;
    const list = doc.getElementById("messages");
    if (on && list && typeof MutationObserver === "function") { watcher = new MutationObserver(() => mountLive()); watcher.observe(list, { childList: true }); }
    if (on) mountLive();
  }

  function decorate(thread, msg, index, _ctx, actions, div) {
    if (msg.role === "user" && thread.messages[index + 1]?.role === "assistant" && thread.messages[index + 1]?.model === "Tiny SD") actions.querySelector('[data-action="edit-message"]')?.remove();   // a drawing's prompt: Reuse the settings changes it
    // an answer of the image model is not an answer of the language model: it is not regenerated or continued by the chat model (Draw again does that)
    if (msg.role === "assistant" && msg.model === "Tiny SD") for (const b of actions.querySelectorAll('[data-action="regenerate"], [data-action="continue"], [data-action="retry"]')) b.remove();
    // its own sentence says what happened, so the chat's note about retrying or continuing a reply is taken off; a drawing the page did not live to finish says so
    if (msg.role === "assistant" && msg.model === "Tiny SD" && msg.status && active?.messageId !== msg.id) {
      div.querySelector(".message-meta .badge")?.closest(".message-meta")?.remove();
      if (msg.status === STATUS.INTERRUPTED && !msg.pictures?.length) { const body = div.querySelector(".message-body"); if (body) body.textContent = INTERRUPTED_LINE; }
    }
    if (!Array.isArray(msg.pictures) || !msg.pictures.length) return;
    for (const record of msg.pictures) {
      const fig = el("figure", "drawn-picture"); fig.dataset.picture = record.id;
      const img = el("img"); img.alt = pictureAlt(record.prompt); img.width = record.width || 512; img.height = record.height || 512; img.loading = "lazy";
      const cap = el("figcaption", "muted", honestyLine(record));
      const details = el("details", "picture-details"); details.append(el("summary", null, "Details"));
      const list = el("dl"); for (const [k, v] of pictureDetails(record)) list.append(el("dt", null, k), el("dd", null, v));
      details.append(list, el("p", "muted", LOOK_NOTE));
      const bar = el("div", "picture-actions");
      const btn = (label, run) => { const b = el("button", "secondary", label); b.type = "button"; b.addEventListener("click", run); bar.append(b); return b; };
      btn("Save to device", async () => { const p = await picturePromise(record); if (!p.url) { showToast(p.error); return; } const a = el("a"); a.href = p.url; a.download = "picture-" + (record.seed ?? "drawn") + ".png"; doc.body.append(a); a.click(); a.remove(); });
      btn("Draw again", () => { if (record.prompt) void draw({ prompt: record.prompt, negative: record.negative || "", steps: record.steps || 8, seed: randomSeed(), guidance: record.guidance ?? 7.5 }); });
      btn("Reuse the settings", () => openDraw({ prompt: record.prompt, negative: record.negative, steps: record.steps, seed: record.seed, guidance: record.guidance }));
      btn("Delete the picture", () => deletePicture(thread, msg, record));
      fig.append(img, cap, details, bar);
      div.append(fig);
      picturePromise(record).then((p) => { if (p.url) img.src = p.url; else { img.replaceWith(el("p", "picture-missing", p.error)); } });
    }
  }

  async function deletePicture(thread, msg, record) {
    if (!await confirmDialog("Delete this picture?", "The picture will be deleted from this browser. Its prompt stays in the chat.", "Delete the picture", { danger: true })) return;
    const before = { pictures: msg.pictures, content: msg.content };
    msg.pictures = msg.pictures.filter((p) => p.id !== record.id);
    if (!msg.pictures.length) { delete msg.pictures; msg.content = "Picture deleted. Prompt: " + (record.prompt || ""); }
    touch(thread);
    const outcome = await app.persistThreads(thread.id, "The picture was not deleted");
    if (!outcome.saved && !outcome.unknown) { msg.pictures = before.pictures; msg.content = before.content; renderMessages(thread); return; }
    dataCache.delete(record.docId);
    if (outcome.saved) await forgetDocs([record.docId]);   // unknown: kept for now, the start-up prune removes it if no stored chat refers to it
    renderMessages(thread);
  }

  /** Every picture in every chat: the records are taken off their messages, then the documents are erased. Asks first. */
  async function deleteAll() {
    const threads = app.threads(), hits = [];
    for (const t of threads) for (const m of t.messages) if (Array.isArray(m.pictures) && m.pictures.length) hits.push([t, m]);
    if (!hits.length) return 0;
    const n = hits.reduce((k, [, m]) => k + m.pictures.length, 0);
    const what = n === 1 ? "1 picture you drew will be deleted from this browser. Its prompt stays in the chat." : `${n} pictures you drew will be deleted from this browser. Their prompts stay in the chats.`;
    if (!await confirmDialog("Delete all pictures?", what + " This cannot be undone.", "Delete pictures", { danger: true })) return 0;
    const undo = [];
    for (const [t, m] of hits) { undo.push([t, m, m.pictures, m.content]); m.content = "Picture deleted. Prompt: " + (m.pictures[0]?.prompt || ""); delete m.pictures; touch(t); }
    const touched = [...new Set(hits.map(([t]) => t.id))];
    const outcome = await app.persistThreads(touched, "The pictures were not deleted");
    // a chat whose save was refused (another tab changed it) keeps its pictures; the others are erased
    // (when the outcome is unknown the documents are kept: the start-up prune removes any that no stored chat refers to)
    const refused = new Set(outcome.ok ? (outcome.conflicts || []).map((c) => c.thread) : touched);
    const ids = [];
    let erased = 0;
    for (const [t, m, pictures, content] of undo) {
      if (refused.has(t.id)) { m.pictures = pictures; m.content = content; continue; }
      ids.push(...pictures.map((p) => p.docId)); erased += pictures.length;
    }
    for (const id of ids) dataCache.delete(id);
    await forgetDocs(ids);
    const open = app.currentThread(); if (open) renderMessages(open);
    return erased;
  }

  messageDecorators.push(decorate);
  const entry = { label: "Draw a picture", icon: "image", desc: "On this device, from your words", open: () => openDraw(), visible: () => !app.currentThread()?.mind };
  return {
    openDraw, draw, stop, deleteAll,
    get drawing() { return active ? { threadId: active.threadId, messageId: active.messageId, line: active.line } : null; },
    attach(registry) {
      registry.register("plus", { id: "draw", order: 45, ...entry });
      registry.register("explore", { id: "draw", order: 12, ...entry });
    },
  };
}
