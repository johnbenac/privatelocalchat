// The link that carries a chat's title, instructions and unsent message to another browser, and the reader for links a person pastes. Pure: no DOM, no storage.
//
//   ADDRESS-OF-THIS-COPY#chat=BASE64URL({ "format": "plc-chat-link/1", "title": "...", "system": "...", "prompt": "..." })
//
// Everything is after the "#": a browser never sends that part of an address to a server, neither in the request nor in a referrer. It is readable by anyone who has the link (it is
// not encrypted). Links made before this format held the same text, or provider settings and even an API token, in the query string, which the host receives when they are opened.
// The app no longer acts on those when they are opened (the first script of index.html takes them out of the address); a person can paste one, and it is read here, on the device.
import { fromBase64Url, hasSettingsFragment, MAX_JSON_BYTES, readIncoming, toBase64Url } from "./settings-transfer.mjs";

export const CHAT_LINK_FORMAT = "plc-chat-link/1";
export const CHAT_FRAGMENT_KEY = "chat";
/** The names older links used in the query string, by field. */
export const OLD_CHAT_PARAMS = Object.freeze({ title: ["title", "chat", "name"], system: ["system", "systemPrompt", "system_prompt"], prompt: ["prompt", "message", "msg"] });
const FIELDS = Object.keys(OLD_CHAT_PARAMS);
const DAMAGED = "This chat link is incomplete or damaged.";
const fail = (message) => ({ ok: false, message });

/** The link for these values, or `base` alone when all are empty. Throws a RangeError with a message for the person when the text is too long for a link. */
export function makeChatLink(base, values) {
  const body = { format: CHAT_LINK_FORMAT };
  for (const f of FIELDS) { const text = String(values?.[f] ?? "").trim(); if (text) body[f] = text; }
  if (Object.keys(body).length === 1) return base;
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  if (bytes.length > MAX_JSON_BYTES) throw new RangeError("This text is too long for a link. Export the chat as a file instead.");
  return base + "#" + CHAT_FRAGMENT_KEY + "=" + toBase64Url(bytes);
}

/** null when the fragment holds no chat link; otherwise { ok: true, chat: { title, system, prompt } } or { ok: false, message }. */
export function readChatFragment(hash) {
  const params = new URLSearchParams(String(hash ?? "").replace(/^#/, ""));
  if (!params.has(CHAT_FRAGMENT_KEY)) return null;
  const encoded = params.get(CHAT_FRAGMENT_KEY);
  if (encoded.length > Math.ceil((MAX_JSON_BYTES * 4) / 3)) return fail("This chat link is too long to read.");
  let raw;
  try { raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(fromBase64Url(encoded))); } catch { return fail(DAMAGED); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail(DAMAGED);
  if (raw.format !== CHAT_LINK_FORMAT) return fail("This chat link was made by a different version of the app and cannot be read here.");
  if (FIELDS.some((f) => raw[f] !== undefined && typeof raw[f] !== "string")) return fail(DAMAGED);
  const chat = Object.fromEntries(FIELDS.map((f) => [f, raw[f] ?? ""]));
  return FIELDS.some((f) => chat[f]) ? { ok: true, chat } : fail(DAMAGED);
}

function readOldChatQuery(search) {
  const params = new URLSearchParams(search);
  const chat = Object.fromEntries(FIELDS.map((f) => [f, OLD_CHAT_PARAMS[f].map((k) => params.get(k)).find(Boolean) ?? ""]));
  return FIELDS.some((f) => chat[f]) ? { ok: true, chat } : null;
}

/** A link a person pasted, old or new: { chat, settings }, each a reader's result or null. Both null means it holds nothing this app can use. Nothing is requested. */
export function readPastedLink(text) {
  let url;
  try { url = new URL(String(text ?? "").trim()); } catch { return { chat: null, settings: null }; }
  return {
    chat: readChatFragment(url.hash) ?? readOldChatQuery(url.search),
    settings: hasSettingsFragment(url.hash) || url.search ? readIncoming({ hash: url.hash, search: url.search }) : null
  };
}
