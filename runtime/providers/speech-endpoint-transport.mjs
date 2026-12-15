// SPDX-License-Identifier: AGPL-3.0-only
// The transport of a synchronous audio/speech request (provenance and the extraction record: docs/SPEECH-ENDPOINT.md).
const formats = Object.freeze({
  mp3: "audio/mpeg", wav: "audio/wav", opus: "audio/ogg",
  aac: "audio/aac", flac: "audio/flac", pcm: "audio/pcm"
});
const maxBytes = 32 * 1024 * 1024;

export class EndpointSpeechError extends Error {
  constructor(kind, code, { submitted = false, ambiguous = false } = {}) {
    super(code);
    this.name = "EndpointSpeechError";
    this.class = kind;
    this.code = code;
    this.submitted = submitted;
    this.ambiguous = ambiguous;
  }
}

export function endpointActionURL(endpoint, action) {
  let url;
  try { url = new URL(endpoint); }
  catch { throw new EndpointSpeechError("invalid-request", "speech-endpoint-invalid"); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new EndpointSpeechError("invalid-request", "speech-endpoint-invalid");
  }
  for (const key of url.searchParams.keys()) {
    if (/^(key|api[_-]?key|access[_-]?(token|key)|refresh[_-]?token|id[_-]?token|token|jwt|password|secret|authorization|auth|signature|sig|x-amz-.+|x-goog-.+)$/i.test(key)) {
      throw new EndpointSpeechError("invalid-request", "speech-endpoint-invalid");
    }
  }
  url.pathname = url.pathname.replace(/\/$/, "") + "/" + action;
  return url.href;
}

export const endpointSpeechURL = endpoint => endpointActionURL(endpoint, "audio/speech");

export function endpointSpeechBody({ model, text, voice, response_format, speed, instructions }) {
  if (![model, text, voice].every(value => typeof value === "string" && value.trim()) ||
      !Object.hasOwn(formats, response_format) ||
      speed !== undefined && (typeof speed !== "number" || !Number.isFinite(speed)) ||
      instructions !== undefined && typeof instructions !== "string") {
    throw new EndpointSpeechError("invalid-request", "speech-input-invalid");
  }
  return { model, input: text, voice, response_format,
    ...(speed === undefined ? {} : { speed }),
    ...(instructions === undefined ? {} : { instructions }) };
}

function abortFault(submitted) {
  return new EndpointSpeechError("aborted", "deliberate-abort", { submitted });
}

async function readAudio(response) {
  if (!response.body) throw new EndpointSpeechError("output-invalid", "speech-output-empty", { submitted: true });
  const reader = response.body.getReader();
  const pieces = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) throw new EndpointSpeechError("output-invalid", "speech-output-too-large", { submitted: true });
      pieces.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!length) throw new EndpointSpeechError("output-invalid", "speech-output-empty", { submitted: true });
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const piece of pieces) {
    bytes.set(piece, offset);
    offset += piece.byteLength;
  }
  return bytes;
}

export function createEndpointSpeechTransport({ fetch: fetcher = globalThis.fetch, credentials } = {}) {
  return async function synthesize({ endpoint, selection, model, ...input }, { signal } = {}) {
    if (signal?.aborted) throw abortFault(false);
    if (selection?.id !== model?.id || selection?.revision !== model?.revision ||
        typeof selection?.revision !== "string" || !selection.revision) {
      throw new EndpointSpeechError("invalid-request", "selection-changed");
    }
    const url = endpointSpeechURL(endpoint);
    const body = endpointSpeechBody({ ...input, model: model.id });
    const token = await credentials?.get(endpoint);
    if (signal?.aborted) throw abortFault(false);
    let response;
    try {
      response = await fetcher(url, { method: "POST", mode: "cors", credentials: "omit",
        redirect: "error", referrerPolicy: "no-referrer", cache: "no-store", signal,
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
        body: JSON.stringify(body) });
    } catch {
      if (signal?.aborted) throw abortFault(true);
      throw new EndpointSpeechError("runtime-fault", "submission-outcome-unknown", { submitted: true, ambiguous: true });
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if ([401, 403, 429].includes(response.status)) {
        throw new EndpointSpeechError("provider-unavailable",
          response.status === 429 ? "provider-capacity-refused" : "provider-auth-refused", { submitted: true });
      }
      throw new EndpointSpeechError("runtime-fault", "provider-http-failure",
        { submitted: true, ambiguous: response.status >= 500 });
    }
    const mimeType = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() || formats[body.response_format];
    if (!(mimeType.startsWith("audio/") || mimeType === "application/octet-stream")) {
      await response.body?.cancel().catch(() => {});
      throw new EndpointSpeechError("output-invalid", "speech-output-not-audio", { submitted: true });
    }
    try { return { bytes: await readAudio(response), mimeType }; }
    catch (error) {
      if (error instanceof EndpointSpeechError) throw error;
      if (signal?.aborted) throw abortFault(true);
      throw new EndpointSpeechError("output-invalid", "response-unreadable", { submitted: true });
    }
  };
}
