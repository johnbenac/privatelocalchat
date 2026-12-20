// Pictures a person draws (docs/IMAGE-GENERATION-PLAN.md): the record a message keeps for each picture, its limits, and the words that
// describe it. Pure: no storage, no page. The picture's bytes are a document in plc-docs (kind "picture", a PNG data URL), never in the message.
//
// record { id, kind: "drawn", docId, sha256, mime, bytes, width, height, prompt, negative, steps, seed, guidance, sampler, vaeTileSize,
//          model: { id, revision, name }, madeOn, madeAt, ms }

export const PICTURE_LIMITS = Object.freeze({
  perMessage: 8,           // records kept on one message
  perChat: 40,             // pictures one chat may hold (the plan, section 14)
  bytes: 2 * 1024 * 1024,  // one picture's PNG bytes (a 512 by 512 Tiny SD picture is well under 1 MB)
  prompt: 1000             // the engine's bound for the prompt and the negative prompt
});

export const PICTURE_DOC_KIND = "picture";

const SHA256 = /^[0-9a-f]{64}$/;
const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : undefined);
const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : undefined);
const fin = (v, lo, hi) => (Number.isFinite(v) && v >= lo && v <= hi ? v : undefined);

// Fields this build does not know are kept (plain data, a little of it), so a record that passed through a newer version comes out whole.
const KNOWN = new Set(["id", "kind", "docId", "sha256", "mime", "bytes", "width", "height", "prompt", "negative", "steps", "seed", "guidance", "sampler",
  "vaeTileSize", "model", "madeOn", "madeAt", "ms"]);
const MAX_EXTRA_KEYS = 10, MAX_EXTRA_BYTES = 2000;

/** One picture record, checked and cut to its bounds; null when it names no picture (no id or no document id). */
export function normalizePicture(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const id = str(raw.id, 120), docId = str(raw.docId, 120);
  if (!id || !docId) return null;
  const p = { id, kind: str(raw.kind, 40) || "drawn", docId };
  const set = (key, value) => { if (value !== undefined) p[key] = value; };
  set("sha256", typeof raw.sha256 === "string" && SHA256.test(raw.sha256) ? raw.sha256 : undefined);
  set("mime", str(raw.mime, 60));
  set("bytes", int(raw.bytes, 0, 1e9));
  set("width", int(raw.width, 1, 16384));
  set("height", int(raw.height, 1, 16384));
  set("prompt", str(raw.prompt, PICTURE_LIMITS.prompt));
  set("negative", str(raw.negative, PICTURE_LIMITS.prompt));
  set("steps", int(raw.steps, 1, 1000));
  set("seed", int(raw.seed, 0, 4294967295));
  set("guidance", fin(raw.guidance, 0, 100));
  set("sampler", str(raw.sampler, 80));
  set("vaeTileSize", int(raw.vaeTileSize, 0, 4096));
  if (raw.model && typeof raw.model === "object" && !Array.isArray(raw.model)) {
    const model = {};
    for (const key of ["id", "revision", "name"]) { const v = str(raw.model[key], 200); if (v) model[key] = v; }
    if (Object.keys(model).length) p.model = model;
  }
  set("madeOn", str(raw.madeOn, 200));
  set("madeAt", fin(raw.madeAt, 0, 1e15));
  set("ms", fin(raw.ms, 0, 1e10));
  let kept = 0, size = 0;
  for (const key of Object.keys(raw)) {
    if (KNOWN.has(key) || key === "__proto__" || key === "constructor" || key === "prototype" || kept >= MAX_EXTRA_KEYS) continue;
    let text; try { text = JSON.stringify(raw[key]); } catch { continue; }
    if (text === undefined || size + text.length > MAX_EXTRA_BYTES) continue;
    p[key] = JSON.parse(text); kept++; size += text.length;
  }
  return p;
}

/** The picture records of a message: readable ones only, at most PICTURE_LIMITS.perMessage, no id twice. */
export function normalizePictures(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set(), out = [];
  for (const raw of list) {
    const p = normalizePicture(raw);
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id); out.push(p);
    if (out.length >= PICTURE_LIMITS.perMessage) break;
  }
  return out;
}

/** The documents a message's pictures keep alive (prune, the storage screen and backups count them). */
export const pictureDocIds = (message) => (Array.isArray(message?.pictures) ? message.pictures : [])
  .map((p) => p?.docId).filter((id) => typeof id === "string" && id);

/** Every document the saved chats refer to: attachments and drawn pictures. A build that counted only attachments would prune pictures
 *  (docs/IMAGE-GENERATION-PLAN.md section 6), which is why this shipped one release before any picture is written. */
export const referencedDocIdsOf = (threads) => (Array.isArray(threads) ? threads : []).flatMap((t) => (Array.isArray(t?.messages) ? t.messages : [])
  .flatMap((m) => [...(Array.isArray(m?.attachments) ? m.attachments : []).map((a) => a?.id).filter((id) => typeof id === "string" && id), ...pictureDocIds(m)]));

// ---- the words (Brand's wording notes, docs/IMAGE-GENERATION-PLAN.md section 14): "draw" and "picture"; no raw ids in a sentence -------------------------------------------

/** The plain sentence a picture's message holds, so every build and every text export says what happened without the picture. */
export const pictureSentence = (prompt) => "Drew a picture: " + String(prompt ?? "").trim();

/** Alt text: the prompt, stated as the prompt. The app does not know what the picture shows. */
export const pictureAlt = (prompt) => "Picture drawn from your prompt: " + String(prompt ?? "").trim();

/** The line under a picture, from its record. On this device it says nothing was sent; the revision is in the details, not here. */
export function honestyLine(record) {
  const name = record?.model?.name || "the model";
  if (!record?.madeOn || record.madeOn === "this device") return `Drawn on this device by ${name} from your prompt. Your prompt and picture were not sent anywhere.`;
  return `Drawn by ${record.madeOn} using ${name}. Your prompt and the picture size were sent there.`;
}

export const LOOK_NOTE = "The app does not look at the picture. Your prompt is the only description it has.";

/** The details list of a picture, label and value, from its record (only what the record holds). */
export function pictureDetails(record) {
  const out = [];
  const add = (label, value) => { if (value !== undefined && value !== null && value !== "") out.push([label, String(value)]); };
  add("Prompt", record?.prompt);
  add("Left out", record?.negative);
  add("Model", [record?.model?.name, record?.model?.revision ? "revision " + record.model.revision.slice(0, 12) : ""].filter(Boolean).join(", "));
  add("Steps", record?.steps);
  add("Seed", record?.seed);
  add("Guidance", record?.guidance);
  add("Sampler", record?.sampler);
  if (Number.isFinite(record?.ms)) add("Time", (record.ms / 1000).toFixed(1) + " s");
  if (Number.isFinite(record?.madeAt)) add("Drawn", new Date(record.madeAt).toLocaleString());
  return out;
}

/** How many pictures a chat holds (records on its messages). */
export const pictureCount = (thread) => (Array.isArray(thread?.messages) ? thread.messages : []).reduce((n, m) => n + (Array.isArray(m?.pictures) ? m.pictures.length : 0), 0);

/** Whether one more picture fits in the chat: { ok } or { ok:false, message }. Nothing is ever deleted to make room. */
/** Safari and every browser built on its engine (all of them on iPhone and iPad): on a Mac the drawing ended the page before a picture was drawn, 2 of 2 tries, so
 * drawing is not offered there until it has been shown to work. Chromium (Chrome, Edge) and Firefox say so in their own words and are not caught. */
// asked before a drawing when the last one did not end in the page (closed, reloaded, or stopped by the browser, most often for memory)
export const UNFINISHED_TITLE = "The last picture did not finish";
export const UNFINISHED_TEXT = "The page was closed, or the browser stopped it, before the last drawing finished. The browser stops a page that runs short of memory, and drawing uses a lot. Try again?";
export const SAFARI_LINE = "Drawing is not available in Safari yet. On the Mac we tried, Safari stopped the page before a picture was drawn.";
export function webKitBrowser(userAgent = "") {
  const ua = String(userAgent);
  return /AppleWebKit\//.test(ua) && !/(Chrome|Chromium|HeadlessChrome)\//.test(ua);
}

export function roomForPicture(thread, limits = PICTURE_LIMITS) {
  const n = pictureCount(thread);
  if (n >= limits.perChat) return { ok: false, message: `This chat already holds ${limits.perChat} pictures, the most one chat can keep. Delete a picture, or save pictures to your device and delete them here, then draw again.` };
  return { ok: true };
}

/** Checks a request before it goes to the engine: the engine's own bounds. { ok, request } or { ok:false, message }. */
export function checkDrawRequest({ prompt, negative = "", steps = 8, seed, guidance = 7.5 } = {}) {
  const p = typeof prompt === "string" ? prompt.trim() : "";
  if (!p) return { ok: false, message: "Write what to draw first." };
  if (p.length > PICTURE_LIMITS.prompt) return { ok: false, message: `The prompt is ${p.length} characters; the most is ${PICTURE_LIMITS.prompt}.` };
  if (typeof negative !== "string" || negative.length > PICTURE_LIMITS.prompt) return { ok: false, message: `What to leave out is longer than ${PICTURE_LIMITS.prompt} characters.` };
  if (!Number.isInteger(steps) || steps < 1 || steps > 50) return { ok: false, message: "Steps must be a whole number from 1 to 50." };
  if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) return { ok: false, message: "The seed must be a whole number from 0 to 4294967295." };
  if (!Number.isFinite(guidance) || guidance < 0 || guidance > 20) return { ok: false, message: "Guidance must be a number from 0 to 20." };
  return { ok: true, request: { prompt: p, negative: negative.trim(), steps, seed, guidance } };
}

/** A new random seed (the default for every picture unless the person sets one). */
export const randomSeed = (rand = () => globalThis.crypto.getRandomValues(new Uint32Array(1))[0]) => rand() >>> 0;

const base64Of = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); };

/** The plc-docs document that holds a picture's bytes (a PNG data URL, as attached pictures are kept). The feature and the data capture write exactly this. */
export function pictureDocument({ id, bytes, width, height, sha256, temporary = false, addedAt = Date.now() }) {
  return { id, name: "Picture", kind: PICTURE_DOC_KIND, size: bytes.length, addedAt, dataUrl: "data:image/png;base64," + base64Of(bytes), width, height, chars: 0, sha256, mime: "image/png", temporary: Boolean(temporary) };
}

/** The record a new picture's message keeps, from the request, the engine's result and where the bytes went. */
export function makePictureRecord({ id, docId, sha256, bytes, width, height, request, result = {}, model, madeOn = "this device", madeAt, ms }) {
  return normalizePicture({
    id, kind: "drawn", docId, sha256, mime: "image/png", bytes, width, height,
    prompt: request.prompt, negative: request.negative || "", steps: result.steps ?? request.steps, seed: result.seed ?? request.seed, guidance: request.guidance,
    sampler: result.sampler, vaeTileSize: result.vaeTileSize, model, madeOn, madeAt, ms
  });
}
