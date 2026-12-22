// The T521 adapter ships in model-runtime, bound to the pinned authored-profiles validators.
// No implicit target, model lookup, chat token access, local engine or fallback on this route.
import { app } from "../vault/vault-store.mjs";
import { PICTURE_LIMITS } from "../pictures/pictures-model.mjs";
import { bindOpenAICompatible } from "../../runtime/providers/provider-openai-compatible.mjs";
import * as contract from "../../vendor/authored-profiles/src/core/providers.mjs";

const { createOpenAICompatibleAdapter, openAICompatibleSettings, providerActionURL } = bindOpenAICompatible(contract);

const SIZE = "512x512";
const ID = "plc-image";
const invalid = () => new Error("Enter an HTTPS API base address without a key, query, or action path.");
const changed = () => new Error("Image provider settings changed. Check the provider and try again.");

function settings(input) {
  const endpoint = input?.endpoint?.trim();
  const model = input?.model?.trim();
  const key = input?.key?.trim();
  if (!key || key.length > 4096 || !/^[!-~]+$/.test(key)) throw new Error("Enter an API key for this image provider.");
  if (!model || model.length > 200 || /\s/.test(model)) throw new Error("Enter the image model ID.");
  let url;
  try { url = new URL(endpoint); } catch { throw invalid(); }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (!(url.protocol === "https:" || (url.protocol === "http:" && loopback)) ||
      !/^https?:\/\//i.test(endpoint) || /[?#\\\s]/.test(endpoint) || url.username || url.password ||
      /\/(images\/generations|chat\/completions|models|responses|audio\/speech)\/*$/i.test(url.pathname) ||
      url.href.length > 200) throw invalid();
  if (model.includes(key) || url.href.includes(key)) throw new Error("Keep the API key separate from the address and model.");
  return { endpoint: url.href.replace(/\/+$/, ""), model, key };
}

async function decode(bytes) {
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  try { return bitmap.width === 512 && bitmap.height === 512; }
  finally { bitmap.close(); }
}

export function createImageProvider({ store = app, fetch = (...args) => globalThis.fetch(...args), verify = decode } = {}) {
  let writing = false, generation = 0;
  const available = () => Boolean(store.exclusive && store.rememberKeys && store.vaultSession && !store.vaultSession.locked);
  function read() {
    if (!available()) return null;
    const value = store.imageProvider();
    if (value == null) return null;
    try { return settings(JSON.parse(value)); }
    catch { return { endpoint: "", model: "", key: "" }; }
  }
  function current() {
    const selected = read();
    return selected && { endpoint: selected.endpoint, model: selected.model, size: SIZE, ready: Boolean(selected.key) && !writing };
  }
  async function write(value) {
    if (!available()) throw new Error("Unlock your vault and turn on Remember API keys first.");
    if (writing) throw changed();
    // Even a later save of the same endpoint cannot reinstate an earlier in-flight request.
    generation++;
    writing = true;
    try { await store.saveImageProvider(value); }
    catch { throw new Error("Could not confirm the image provider change. Check your vault."); }
    finally { writing = false; }
  }
  async function draw({ endpoint, model, prompt }, { signal, observe } = {}) {
    const session = store.vaultSession, started = generation;
    const selected = read();
    function check() {
      signal?.throwIfAborted();
      const configured = read();
      if (writing || started !== generation || !selected?.key || session !== store.vaultSession || configured?.key !== selected.key ||
          endpoint !== configured.endpoint || model !== configured.model) throw changed();
    }
    check();
    if (typeof prompt !== "string" || !prompt.trim() || prompt.length > PICTURE_LIMITS.prompt) throw new Error("Check the drawing prompt.");
    const config = openAICompatibleSettings({ id: ID, kind: "image", location: "external", endpoint, model });
    const destination = providerActionURL(endpoint, "images/generations");
    const adapter = createOpenAICompatibleAdapter({
      credentials: { get(address) {
        check();
        if (address !== config.provider.endpoint) throw changed();
        return selected.key;
      } },
      async fetch(address, options) {
        check();
        if (address !== destination || options.redirect !== "error") throw changed();
        const answered = observe?.({ url: address });
        const response = await fetch(address, options);
        answered?.(response.status);
        if (response.redirected || (response.url && response.url !== destination)) throw changed();
        return response;
      }
    });
    try {
      const { assets: [picture] } = await adapter.generate(config, {
        requestId: globalThis.crypto.randomUUID(), workflow: { id: "plc", version: "1" }, stepId: "image",
        providerId: ID, model: config.selection.model, kind: "image", mode: "sync", inputs: { prompt }, parameters: { size: SIZE }
      }, { signal });
      check();
      const { bytes, mimeType } = picture;
      if (mimeType !== "image/png" || bytes.length < 33 || bytes.length > PICTURE_LIMITS.bytes) throw invalid();
      const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (header.getUint32(12) !== 0x49484452 || header.getUint32(16) !== 512 || header.getUint32(20) !== 512 || !await verify(bytes)) throw invalid();
      check();
      return { bytes, width: 512, height: 512 };
    } catch {
      check();
      throw new Error("The provider did not return a usable 512 × 512 PNG. Nothing was saved.");
    }
  }
  return { available, current, save: async input => write(JSON.stringify(settings(input))), clear: () => write(null), draw };
}

export const imageProvider = createImageProvider();
