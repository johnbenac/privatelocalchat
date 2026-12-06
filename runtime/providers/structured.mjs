// Provenance: copied from spikes/llm/provider/structured.js (FAB-02), unchanged apart from the file name. Pure functions, no DOM.
// Structured-output helpers shared by every adapter. Pure functions, no DOM, testable in Node.
// Rule from the fabric: a malformed structured result is a LOUD failure (attempt-failed, phase "structured"),
// never a silently repaired value. extractJson() only strips Markdown fences and surrounding prose when the
// remaining text parses as exactly one JSON value; it reports HOW it got the value so callers can see repairs.

import { stripEmptyThink } from "./think.mjs";

export function extractJson(text) {
  const raw = stripEmptyThink(text); // Qwen3.5 may start with an empty think block even when thinking is off
  const trimmed = raw.trim();
  const tries = [["as-is", trimmed]];
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fence) tries.push(["fenced", fence[1].trim()]);
  const first = trimmed.search(/[{[]/);
  if (first > 0) {
    const open = trimmed[first]; const close = open === "{" ? "}" : "]";
    const last = trimmed.lastIndexOf(close);
    if (last > first) tries.push(["sliced", trimmed.slice(first, last + 1)]);
  }
  let lastError = "no JSON value found";
  for (const [how, candidate] of tries) {
    try { return { ok: true, how, value: JSON.parse(candidate) }; } catch (e) { lastError = e.message; }
  }
  return { ok: false, error: lastError };
}

// Small JSON-Schema subset: type, enum, const, required, properties, additionalProperties:false, items,
// minimum, maximum, minLength, maxLength, minItems, maxItems. Enough to judge model output; not a general validator.
export function validateSchema(value, schema, path = "$") {
  const errors = [];
  const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);
  const types = schema.type ? [].concat(schema.type) : null;
  if (types) {
    const t = typeOf(value);
    const ok = types.some((want) => want === t || (want === "number" && t === "integer"));
    if (!ok) return [`${path}: expected ${types.join("|")}, got ${t}`];
  }
  if (schema.enum && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) errors.push(`${path}: not in enum ${JSON.stringify(schema.enum)}`);
  if ("const" in schema && JSON.stringify(schema.const) !== JSON.stringify(value)) errors.push(`${path}: expected const`);
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: < minimum ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path}: > maximum ${schema.maximum}`);
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${path}: shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${path}: longer than ${schema.maxLength}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path}: fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path}: more than ${schema.maxItems} items`);
    if (schema.items) value.forEach((v, i) => errors.push(...validateSchema(v, schema.items, `${path}[${i}]`)));
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const k of schema.required || []) if (!(k in value)) errors.push(`${path}.${k}: required`);
    for (const [k, sub] of Object.entries(schema.properties || {})) if (k in value) errors.push(...validateSchema(value[k], sub, `${path}.${k}`));
    if (schema.additionalProperties === false) for (const k of Object.keys(value)) if (!(schema.properties || {})[k]) errors.push(`${path}.${k}: unexpected property`);
  }
  return errors;
}

// Evaluate a finished text against a request's responseFormat. Returns a StructuredReport (see PROVIDER-INTERFACE.md).
export function judgeStructured(text, responseFormat) {
  // Tolerant: only the two structured types we know are judged; anything else (or no type) is treated as plain text, not an error.
  if (!responseFormat || (responseFormat.type !== "json_object" && responseFormat.type !== "json_schema")) return null;
  const ex = extractJson(text);
  if (!ex.ok) return { requested: responseFormat.type, valid: false, stage: "parse", error: ex.error };
  const errors = responseFormat.schema ? validateSchema(ex.value, responseFormat.schema) : [];
  return { requested: responseFormat.type, valid: errors.length === 0, stage: errors.length ? "schema" : "ok", how: ex.how, errors: errors.slice(0, 8), value: ex.value };
}

// ---- opt-in helpers (1.13.0): responseFormat.prefill, .repair, .stopAtClose. Off unless the caller asks. Pure functions. ----
export const STRUCTURED_HELPERS = ["prefill", "repair"];
const REPAIR_KEYS = new Set(["maxRetries", "prompt"]);
export const DEFAULT_REPAIR_PROMPT = "Your previous reply could not be used ({error}). Reply again with only the corrected JSON, with no other text.";
const MAX_PREFILL_CHARS = 2000;
const MAX_REPAIR_PROMPT_CHARS = 1000;
const MAX_REPAIR_ECHO_CHARS = 4000; // how much of the failed reply is shown to the model again

// Returns null when the helper options are absent or fine, else a message for a typed bad-request.
export function checkStructuredHelpers(rf) {
  if (!rf || typeof rf !== "object") return null;
  const { prefill, repair, stopAtClose } = rf;
  if (prefill !== undefined && (typeof prefill !== "string" || prefill.length === 0 || prefill.length > MAX_PREFILL_CHARS)) return `responseFormat.prefill must be a non-empty string of at most ${MAX_PREFILL_CHARS} characters`;
  if (stopAtClose !== undefined && typeof stopAtClose !== "boolean") return "responseFormat.stopAtClose must be true or false";
  if (stopAtClose === true && prefill === undefined) return "responseFormat.stopAtClose needs a responseFormat.prefill that starts a JSON object or array";
  if (repair !== undefined) {
    if (!repair || typeof repair !== "object" || Array.isArray(repair)) return "responseFormat.repair must be an object like {maxRetries: 1}";
    for (const k of Object.keys(repair)) if (!REPAIR_KEYS.has(k)) return `responseFormat.repair.${k} is not a known option (maxRetries, prompt)`;
    if (repair.maxRetries !== undefined && repair.maxRetries !== 0 && repair.maxRetries !== 1) return "responseFormat.repair.maxRetries must be 0 or 1 (one bounded retry at most)";
    if (repair.prompt !== undefined && (typeof repair.prompt !== "string" || repair.prompt.trim().length === 0 || repair.prompt.length > MAX_REPAIR_PROMPT_CHARS)) return `responseFormat.repair.prompt must be a non-empty string of at most ${MAX_REPAIR_PROMPT_CHARS} characters`;
    if (rf.type !== "json_object" && rf.type !== "json_schema") return "responseFormat.repair needs responseFormat.type json_object or json_schema (there is nothing to judge otherwise)";
  }
  return null;
}

export const wantsPrefill = (rf) => typeof rf?.prefill === "string" && rf.prefill.length > 0;
export const wantsRepair = (rf) => !!rf?.repair && (rf.repair.maxRetries ?? 1) >= 1;
// The stop at the closing brace is on by default when a prefill opens an object or array; stopAtClose:false turns it off.
export const wantsStopAtClose = (rf) => wantsPrefill(rf) && rf.stopAtClose !== false && /^\s*[{[]/.test(rf.prefill);

// The messages of the one repair generation: the original conversation, the failed reply as the assistant's turn, then the instruction.
export function repairMessages(messages, failedText, judged, repair) {
  const why = judged ? `${judged.stage}: ${judged.error || (judged.errors || []).join("; ")}`.slice(0, 300) : "invalid";
  const instruction = String(repair?.prompt ?? DEFAULT_REPAIR_PROMPT).replaceAll("{error}", why);
  const shown = failedText.length > MAX_REPAIR_ECHO_CHARS ? failedText.slice(0, MAX_REPAIR_ECHO_CHARS) : failedText;
  return [...messages, { role: "assistant", content: shown }, { role: "user", content: instruction }];
}

// Feeds streamed text; push() returns -1 while the first top-level JSON object or array is still open, else the number of characters of
// that chunk up to and including the closing bracket (strings and escapes respected). `closed` stays true afterwards.
export function createCloseTracker(initial = "") {
  let depth = 0, inString = false, escaped = false, started = false, closed = false;
  const feed = (s) => {
    if (closed) return 0;
    let i = 0;
    for (const ch of s) {
      i += ch.length;
      if (inString) { if (escaped) escaped = false; else if (ch === "\\") escaped = true; else if (ch === '"') inString = false; continue; }
      if (ch === '"') { if (started) inString = true; continue; }
      if (ch === "{" || ch === "[") { depth++; started = true; }
      else if ((ch === "}" || ch === "]") && started) { depth--; if (depth <= 0) { closed = true; return i; } }
    }
    return -1;
  };
  feed(initial);
  return { push: feed, get closed() { return closed; } };
}
