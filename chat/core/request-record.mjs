// "What was sent" (docs/DATA-HANDLING.md): a short record, kept on the prompt, of each request that went to a connected provider. Pure: no storage, no page.
// It says who received it, which model, when, how many things of which kind, and what this browser saw come back. It never holds text, a key or a full address.
//
// message.requests = [{ id, kind, origin, model?, at, data, state, status?, copied? }], oldest first
//   kind    "chat" or "picture"
//   origin  the receiver's origin only (scheme, host, port), never a path or a query
//   data    counts by kind of data (REQUEST_DATA), only the ones above zero
//   state   "unknown" (no response reached this browser) or "acknowledged" (an HTTP response came, with its `status`).
//           Another state word is kept as it is: a later version may write one.
//   copied  true when the chat is a copy: the request was made in the chat it was copied from
//
// The list belongs to the message, not to the chat, and mergeRequests joins what two tabs recorded (chat/encounters/thread-patch.mjs).

export const REQUEST_LIMITS = Object.freeze({ perMessage: 40, count: 1e6, kinds: 12, extraKeys: 10, extraBytes: 1000 });
export const REQUEST_DATA = Object.freeze(["messages", "documents", "pictures", "memory", "instructions", "summaries", "reports"]);

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const WORD = /^[a-z][a-z-]{0,29}$/;

function originOf(value) {
  if (typeof value !== "string" || value.length > 300) return null;
  try { const url = new URL(value); return /^https?:$/.test(url.protocol) && url.origin === value ? value : null; } catch { return null; }
}

const KNOWN = new Set(["id", "kind", "origin", "model", "at", "data", "state", "status", "copied", "__proto__", "constructor", "prototype"]);

/** One record, checked and cut to its bounds; null when it is damaged. A few plain fields it does not know are kept, so a record made by a newer version comes out whole. */
export function normalizeRequest(raw) {
  if (!isObject(raw) || typeof raw.id !== "string" || !raw.id || raw.id.length > 80) return null;
  const origin = originOf(raw.origin);
  if (!origin || ![raw.kind, raw.state].every((v) => typeof v === "string" && WORD.test(v)) || !Number.isFinite(raw.at) || Math.abs(raw.at) > 8.64e15) return null;
  const out = { id: raw.id, kind: raw.kind, origin };
  if (typeof raw.model === "string" && raw.model) out.model = raw.model.slice(0, 200);
  out.at = raw.at;
  out.data = {};
  for (const [key, n] of Object.entries(isObject(raw.data) ? raw.data : {})) {
    if (Object.keys(out.data).length >= REQUEST_LIMITS.kinds) break;
    if (WORD.test(key) && !KNOWN.has(key) && Number.isInteger(n) && n > 0 && n <= REQUEST_LIMITS.count) out.data[key] = n;
  }
  out.state = raw.state;
  if (Number.isInteger(raw.status) && raw.status >= 100 && raw.status <= 599) out.status = raw.status;
  if (raw.copied === true) out.copied = true;
  let kept = 0, size = 0;
  for (const key of Object.keys(raw)) {
    if (KNOWN.has(key) || key.length > 40 || kept >= REQUEST_LIMITS.extraKeys) continue;
    let text; try { text = JSON.stringify(raw[key]); } catch { continue; }
    if (text === undefined || size + text.length > REQUEST_LIMITS.extraBytes) continue;
    out[key] = JSON.parse(text); kept++; size += text.length;
  }
  return out;
}

/** The readable records of a message: no id twice, the newest REQUEST_LIMITS.perMessage. */
export function normalizeRequests(list) {
  if (!Array.isArray(list)) return [];
  const byId = new Map();
  for (const raw of list.slice(-REQUEST_LIMITS.perMessage * 4)) {
    const record = normalizeRequest(raw);
    if (record && !byId.has(record.id)) byId.set(record.id, record);
  }
  return [...byId.values()].slice(-REQUEST_LIMITS.perMessage);
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** What one tab changed (from -> to), applied to the records stored now. A record another tab added or settled meanwhile stays. */
export function mergeRequests(stored, from, to) {
  const before = new Map(normalizeRequests(from).map((r) => [r.id, r])), after = new Map(normalizeRequests(to).map((r) => [r.id, r]));
  const out = new Map(normalizeRequests(stored).map((r) => [r.id, r]));
  for (const id of before.keys()) if (!after.has(id)) out.delete(id);
  for (const [id, record] of after) if (!same(before.get(id), record)) out.set(id, record);
  return [...out.values()].sort((a, b) => a.at - b.at).slice(-REQUEST_LIMITS.perMessage);
}

const eachMessage = (thread, change) => ({ ...thread, messages: thread.messages.map((m) => (m && m.requests !== undefined ? change(m) : m)) });

/** A copy of a chat says that its records are copies. */
export const markRequestsCopied = (thread) => eachMessage(thread, (m) => ({ ...m, requests: normalizeRequests(m.requests).map((r) => ({ ...r, copied: true })) }));

/** A chat given to another person, or taken from one, goes without the records: they are the owner's own history. */
export const withoutRequests = (thread) => eachMessage(thread, ({ requests, ...rest }) => rest);
