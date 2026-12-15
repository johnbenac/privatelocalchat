// SPDX-License-Identifier: AGPL-3.0-only
// The speech-recognition adapter family, endpoint member (T2775): transcription by a service the person configured, over an OpenAI-style
// `POST <base>/audio/transcriptions` with a multipart upload. This is ONE protocol; another protocol is another adapter registered under its own
// name, so the service, the protocol and the synthesis engine are each chosen on their own.
//
// SEPARATE ENTRY. Nothing in the default path imports it. `fetch` and the credential reader are INJECTED; nothing is cached, retried or sent anywhere
// else, and nothing falls back to another engine. The request is the same as the on-device recogniser's (`transcribe` with 16 kHz mono Float32 PCM), so a
// consumer swaps engines without changing what it sends. The audio leaves the device: `load()` needs `config.destination.locality`
// (device-loopback | self-hosted | third-party) and reports the endpoint host, exactly as the synthesis endpoint does.
import { endpointActionURL, EndpointSpeechError } from "./speech-endpoint-transport.mjs";
import { CONNECTION_LOCALITY } from "./engine-registry.mjs";

export const SAMPLE_RATE = 16000;
const MIN_SAMPLES = 4800, MAX_SAMPLES = 480000;
const MAX_TEXT = 200000;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const engineError = (code, message) => Object.assign(new Error(message), { name: "SpeechEndpointError", code });

/** 16-bit little-endian mono WAV bytes from normalized Float32 PCM. */
export function wavFromFloat32(samples, rate = SAMPLE_RATE) {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const v = new DataView(bytes.buffer);
  const tag = (o, t) => { for (let i = 0; i < 4; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  tag(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); tag(8, "WAVE"); tag(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); tag(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 32767 | 0, true);
  return bytes;
}

export function classifyEndpointRecognitionError(err) {
  if (err instanceof EndpointSpeechError) {
    const category = { "invalid-request": "invalid-request", aborted: "aborted", "provider-unavailable": "provider-unavailable", "output-invalid": "output-invalid", "runtime-fault": "runtime-fault" }[err.class] ?? "runtime-fault";
    return { class: category, code: err.code, reason: err.code, advice: err.message, providerFault: category === "runtime-fault", recoverable: false, submitted: err.submitted, ambiguous: err.ambiguous };
  }
  if (err?.name === "SpeechEndpointError") return { class: err.code === "aborted" ? "aborted" : err.code === "credential-over-plain-http" ? "refused" : "invalid-request", code: err.code, reason: err.code, advice: err.message, providerFault: false, recoverable: false };
  return undefined;
}
export const endpointRecognitionHooks = Object.freeze({ classifyError: classifyEndpointRecognitionError });

export class EndpointRecognitionAdapter {
  constructor({ fetch: fetcher, credentials } = {}) { this.fetch = fetcher; this.credentials = credentials; this.config = null; this.busy = false; }
  async load(config = {}) {
    const { endpoint, destination, model } = config;
    if (typeof endpoint !== "string") throw engineError("bad-config", "config.endpoint (the API base) is required");
    if (!destination || !CONNECTION_LOCALITY.includes(destination.locality)) throw engineError("destination-required", `config.destination.locality must be one of ${CONNECTION_LOCALITY.join(", ")}`);
    if (typeof model?.id !== "string" || typeof model?.revision !== "string" || !model.id || !model.revision) throw engineError("bad-config", "config.model needs an id and a revision");
    const url = new URL(endpointActionURL(endpoint, "audio/transcriptions"));
    if (destination.locality === "device-loopback" && !LOOPBACK.has(url.hostname)) throw engineError("bad-config", "a device-loopback destination must be a loopback host");
    this.config = { endpoint, model: { id: model.id, revision: model.revision }, language: typeof config.language === "string" ? config.language : undefined, destination: { locality: destination.locality, host: url.host } };
    return { modelId: model.id, capabilities: { kind: "speech-recognition", operation: "transcribe", sampleRate: SAMPLE_RATE, channels: 1, minSamples: MIN_SAMPLES, maxSamples: MAX_SAMPLES, destination: { ...this.config.destination } } };
  }
  async invoke(name, request, signal) {
    const { samples, sampleRate } = request ?? {};
    if (name !== "transcribe" || sampleRate !== SAMPLE_RATE || !(samples instanceof Float32Array) || samples.length < MIN_SAMPLES || samples.length > MAX_SAMPLES ||
        samples.some((x) => !Number.isFinite(x) || Math.abs(x) > 1) || Object.keys(request).some((k) => !["invocationId", "samples", "sampleRate"].includes(k))) {
      throw new EndpointSpeechError("invalid-request", "transcription-input-invalid");
    }
    if (!this.config) throw engineError("not-loaded", "the transcription endpoint is not loaded");
    if (this.busy) throw engineError("busy", "wait for the current transcription");
    if (signal?.aborted) throw new EndpointSpeechError("aborted", "deliberate-abort", { submitted: false });
    const { endpoint, model, destination, language } = this.config;
    const url = endpointActionURL(endpoint, "audio/transcriptions");
    const secure = new URL(url).protocol === "https:" || LOOPBACK.has(new URL(url).hostname);
    const token = await this.credentials?.get?.(endpoint);
    if (token && !secure) throw engineError("credential-over-plain-http", "refusing to send a credential over plain http to a non-loopback host"); // before anything is sent
    if (signal?.aborted) throw new EndpointSpeechError("aborted", "deliberate-abort", { submitted: false });
    const form = new FormData();
    form.append("file", new Blob([wavFromFloat32(samples)], { type: "audio/wav" }), "audio.wav");
    form.append("model", model.id);
    form.append("response_format", "json");
    if (language) form.append("language", language);
    this.busy = true;
    try {
      let response;
      try {
        response = await this.fetch(url, { method: "POST", mode: "cors", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store", signal,
          headers: token ? { Authorization: "Bearer " + token } : {}, body: form });
      } catch {
        if (signal?.aborted) throw new EndpointSpeechError("aborted", "deliberate-abort", { submitted: true });
        throw new EndpointSpeechError("runtime-fault", "submission-outcome-unknown", { submitted: true, ambiguous: true });
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        if ([401, 403, 429].includes(response.status)) throw new EndpointSpeechError("provider-unavailable", response.status === 429 ? "provider-capacity-refused" : "provider-auth-refused", { submitted: true });
        throw new EndpointSpeechError("runtime-fault", "provider-http-failure", { submitted: true, ambiguous: response.status >= 500 });
      }
      let body;
      try {
        const raw = await response.text();
        if (raw.length > MAX_TEXT) throw 0;
        body = JSON.parse(raw);
      } catch {
        if (signal?.aborted) throw new EndpointSpeechError("aborted", "deliberate-abort", { submitted: true });
        throw new EndpointSpeechError("output-invalid", "transcription-output-invalid", { submitted: true });
      }
      if (typeof body?.text !== "string") throw new EndpointSpeechError("output-invalid", "transcription-output-invalid", { submitted: true });
      return { text: body.text, destination: { ...destination } };
    } finally { this.busy = false; }
  }
  async unload() { this.config = null; }
  async stats() { return this.config ? { destination: { ...this.config.destination } } : null; }
}

/** Register the engine "speech-endpoint-transcriptions" (kind speech-recognition, group speech-in, operation transcribe, locality by-connection). */
export function registerEndpointRecognition(registry, { fetch: fetcher = globalThis.fetch, credentials } = {}) {
  if (!registry || typeof registry.register !== "function") throw new TypeError("registerEndpointRecognition: a registry is required");
  return registry.register("speech-endpoint-transcriptions", {
    kind: "speech-recognition", group: "speech-in", ops: ["transcribe"], locality: "by-connection",
    createAdapter: () => new EndpointRecognitionAdapter({ fetch: fetcher, credentials }),
    license: "AGPL-3.0-only",
  });
}
