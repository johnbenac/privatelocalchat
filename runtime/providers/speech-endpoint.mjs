// SPDX-License-Identifier: AGPL-3.0-only
// The speech-synthesis adapter family, endpoint member (T2773): speech from a service the person configured (a local server, a self-hosted one or a hosted one) over an
// OpenAI-style `POST <base>/audio/speech`. The transport is in speech-endpoint-transport.mjs (provenance: docs/SPEECH-ENDPOINT.md); this file wraps it as a registry engine.
//
// SEPARATE ENTRY. Nothing in the default path imports this file. It names no application code and reads no storage: the fetch function and the credential reader are
// INJECTED (`registerSpeechEndpoint(registry, { fetch, credentials })`), so a consumer decides where the token lives. Nothing here caches, retries or falls back to another engine.
//
// Where the audio goes is a property of the CONNECTION, not of the engine: one engine can reach a loopback server, a self-hosted one or a hosted one. `load(config)` therefore
// needs `config.destination = { locality: "device-loopback" | "self-hosted" | "third-party" }` and reports the endpoint's host back, so the consumer can show where text is sent.
// A bearer token is sent only over https, or over http to a loopback host; any other plain-http endpoint with a credential is refused before anything is sent.
import { createEndpointSpeechTransport, endpointSpeechURL, EndpointSpeechError } from "./speech-endpoint-transport.mjs";
import { CONNECTION_LOCALITY } from "./engine-registry.mjs";

export const SPEECH_ENDPOINT_ERROR_CODES = Object.freeze(["bad-config", "not-loaded", "destination-required", "credential-over-plain-http", "aborted"]);
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const engineError = (code, message) => Object.assign(new Error(message), { name: "SpeechEndpointError", code });
const abortError = () => engineError("aborted", "Speech cancelled");

/** classifyError for the host's hook: the transport's classes map straight through; nothing is guessed. */
export function classifySpeechEndpointError(err) {
  if (err instanceof EndpointSpeechError) {
    const category = { "invalid-request": "invalid-request", aborted: "aborted", "provider-unavailable": "provider-unavailable", "output-invalid": "output-invalid", "runtime-fault": "runtime-fault" }[err.class] ?? "runtime-fault";
    return { class: category, code: err.code, reason: err.code, advice: err.message, providerFault: category === "runtime-fault", recoverable: false, submitted: err.submitted, ambiguous: err.ambiguous };
  }
  if (err?.name === "SpeechEndpointError") return { class: err.code === "aborted" ? "aborted" : err.code === "credential-over-plain-http" ? "refused" : "invalid-request", code: err.code, reason: err.code, advice: err.message, providerFault: false, recoverable: false };
  return undefined;
}
export const speechEndpointHooks = Object.freeze({ classifyError: classifySpeechEndpointError });

export class SpeechEndpointAdapter {
  constructor({ fetch: fetcher, credentials } = {}) {
    this.fetch = fetcher; this.credentials = credentials; this.config = null; this.synthesize = null;
  }
  async load(config = {}) {
    const { endpoint, destination, model } = config;
    if (typeof endpoint !== "string") throw engineError("bad-config", "config.endpoint (the API base, for example the service's /v1 address) is required");
    if (!destination || !CONNECTION_LOCALITY.includes(destination.locality)) throw engineError("destination-required", `config.destination.locality must be one of ${CONNECTION_LOCALITY.join(", ")}`);
    if (typeof model?.id !== "string" || typeof model?.revision !== "string" || !model.id || !model.revision) throw engineError("bad-config", "config.model needs an id and a revision");
    const url = new URL(endpointSpeechURL(endpoint)); // throws a typed refusal for a bad endpoint
    if (destination.locality === "device-loopback" && !LOOPBACK.has(url.hostname)) throw engineError("bad-config", "a device-loopback destination must be a loopback host");
    this.config = { endpoint, model: { id: model.id, revision: model.revision }, destination: { locality: destination.locality, host: url.host } };
    this.synthesize = createEndpointSpeechTransport({ fetch: this.fetch, credentials: this.credentials });
    return { modelId: model.id, capabilities: { kind: "speech-synthesis", destination: { ...this.config.destination }, formats: ["mp3", "wav", "opus", "aac", "flac", "pcm"] } };
  }
  async invoke(name, request, signal) {
    if (name !== "synthesize") throw engineError("bad-config", `the speech endpoint answers synthesize, not ${String(name)}`);
    if (!this.synthesize) throw engineError("not-loaded", "the speech endpoint is not loaded");
    if (signal?.aborted) throw abortError();
    const { endpoint, model, destination } = this.config;
    const url = new URL(endpoint);
    if (url.protocol !== "https:" && !LOOPBACK.has(url.hostname) && await this.credentials?.get?.(endpoint)) {
      throw engineError("credential-over-plain-http", "refusing to send a credential over plain http to a non-loopback host"); // before anything is sent
    }
    const out = await this.synthesize({ endpoint, selection: { id: request.model?.id ?? model.id, revision: request.model?.revision ?? model.revision }, model, text: request.text, voice: request.voice, response_format: request.response_format ?? "wav", speed: request.speed, instructions: request.instructions }, { signal });
    return { audio: out.bytes, mimeType: out.mimeType, destination: { ...destination } };
  }
  async unload() { this.config = null; this.synthesize = null; }
  async stats() { return this.config ? { destination: { ...this.config.destination } } : null; }
}

/** Register the engine "speech-endpoint" (kind speech-synthesis, group speech-out, operation synthesize, locality by-connection). */
export function registerSpeechEndpoint(registry, { fetch: fetcher = globalThis.fetch, credentials } = {}) {
  if (!registry || typeof registry.register !== "function") throw new TypeError("registerSpeechEndpoint: a registry is required");
  return registry.register("speech-endpoint", {
    kind: "speech-synthesis", group: "speech-out", ops: ["synthesize"], locality: "by-connection",
    createAdapter: () => new SpeechEndpointAdapter({ fetch: fetcher, credentials }),
    license: "AGPL-3.0-only",
  });
}
export { EndpointSpeechError, endpointSpeechURL, endpointSpeechBody, createEndpointSpeechTransport } from "./speech-endpoint-transport.mjs";
