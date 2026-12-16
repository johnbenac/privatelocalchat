// Pictures a person draws (docs/IMAGE-GENERATION-PLAN.md, board T1596): the record a message keeps for each picture, its limits, and the words that
// describe it. Pure: no storage, no page. The picture's bytes are a document in plc-docs (kind "picture", a PNG data URL), never in the message.
//
// record { id, kind: "drawn", docId, sha256, mime, bytes, width, height, prompt, negative, steps, seed, guidance, sampler, vaeTileSize,
//          model: { id, revision, name }, madeOn, madeAt, ms }

export const PICTURE_LIMITS = Object.freeze({
  perMessage: 8,           // records kept on one message
  perChat: 40,             // pictures one chat may hold (owner answer of T2814)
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
