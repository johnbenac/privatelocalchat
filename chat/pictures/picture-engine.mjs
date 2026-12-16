// The page's side of the drawing engine: starts chat/pictures/picture-worker.mjs, loads Tiny SD in it through the shared host client (runtime/providers/client.mjs) and
// draws one picture at a time. This is the `loadEngine()` the memory manager's resident calls (chat/models/image-resident.mjs): the engine is in memory from open() until unload().
//
//   const engine = await openPictureEngine();
//   const { bytes, width, height, result } = await engine.draw({ prompt, negative, steps, seed, guidance }, { signal, onProgress });
//   await engine.unload();
//
// The graphs are opened one at a time (staged) and the picture is decoded in tiles, the lower-memory way the shared engine offers; both are recorded with each picture.
import { createProvider } from "../../runtime/providers/client.mjs";
import { RUNTIME_BASE, RUNTIME_PINS } from "./picture-runtime.mjs";

export const ENGINE = "tiny-sd";
export const ENGINE_CONFIG = Object.freeze({ stagedSessions: true, reportStages: true });
export const VAE_TILE_SIZE = 32;
const PNG = [137, 80, 78, 71, 13, 10, 26, 10];

let warmed = null;
/** Ask for the drawing runtime's files once, so the page's saved copy keeps them for drawing offline (each is checked again when it is used). */
export function warmRuntime(fetchImpl = (...a) => globalThis.fetch(...a)) {
  warmed ||= Promise.all([RUNTIME_PINS.main, RUNTIME_PINS.glue, ...RUNTIME_PINS.wasmParts].map((pin) => fetchImpl(new URL(pin.name, RUNTIME_BASE).href, { credentials: "omit" }).then((r) => r.arrayBuffer())))
    .then(() => true, () => { warmed = null; return false; });
  return warmed;
}

const refusal = (code, message) => Object.assign(new Error(message || code), { code });

/** Plain words for a refusal or a failure, in the person's terms (Brand's wording notes, docs/IMAGE-GENERATION-PLAN.md section 14). */
export function explainEngineError(error) {
  const code = error?.code || "";
  if (code === "no-webgpu") return "On-device images are not available in this browser.";
  if (code === "no-shader-f16") return "On-device images are not available in this browser.";
  if (code === "not-downloaded") return "The model is not on this device yet. Download the model while you are online.";
  if (code === "cache-corrupt") return "A file of the model is damaged. Check the model in Settings > Models, then try again.";
  if (code === "runtime-invalid") return "The drawing program could not be loaded. Reload the page while you are online and try again.";
  if (code === "startup-timeout") return "The model did not start. Try again.";
  if (code === "invoke-aborted" || error?.name === "AbortError") return "Stopped. Nothing was kept.";
  return "The picture could not be drawn. Try again.";
}

export async function openPictureEngine({
  workerFactory = () => new Worker(new URL("./picture-worker.mjs", import.meta.url), { type: "module" }),
  signal, startupMs = 120000, onProgress = () => {},
} = {}) {
  signal?.throwIfAborted();
  const worker = workerFactory();
  const provider = createProvider(worker, { diagnostics: false });
  const refused = new Promise((_resolve, reject) => {
    worker.addEventListener("message", function onInit(event) {
      if (event.data?.type === "ready" || event.data?.type === "init-refused") worker.removeEventListener("message", onInit);
      if (event.data?.type === "init-refused") reject(refusal(event.data.code));
    });
  });
  let timer, onAbort;
  try {
    const timeout = new Promise((_resolve, reject) => { timer = setTimeout(() => reject(refusal("startup-timeout")), startupMs); });
    const aborted = new Promise((_resolve, reject) => { onAbort = () => reject(signal.reason); signal?.addEventListener("abort", onAbort, { once: true }); });
    worker.postMessage({ type: "init" });
    await Promise.race([refused, timeout, aborted, (async () => {
      await provider.ready();
      await provider.loadEngine(ENGINE, ENGINE_CONFIG, { onProgress });
    })()]);
  } catch (error) {
    provider.terminate("picture-engine-start-failed");
    throw error?.code ? error : refusal(error?.code || "init-failed", error?.message);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }

  let closing = null;
  return {
    /** One picture. Resolves the PNG bytes and the engine's record of how it was made; rejects with a code on Stop or failure (nothing half-made is returned). */
    async draw({ prompt, negative = "", steps = 8, seed = 1234, guidance = 7.5 }, { signal, onProgress = () => {} } = {}) {
      signal?.throwIfAborted();
      if (closing) throw refusal("engine-closed");
      let png = null;
      const { done } = provider.invoke(ENGINE, "generate-image", {
        invocationId: globalThis.crypto.randomUUID(), prompt, negative, steps, seed, guidance, vaeTileSize: VAE_TILE_SIZE,
      }, { signal, onPart(part) { if (part?.kind === "image") png = part.bytes; else onProgress(part); } });
      const terminal = await done;
      if (terminal.type === "invoke-aborted") throw refusal("invoke-aborted");
      if (terminal.type !== "invoke-completed") throw refusal(terminal.error?.code || "invoke-failed", terminal.error?.message);
      if (!(png instanceof Uint8Array) || !PNG.every((b, i) => png[i] === b)) throw refusal("output-invalid");
      const result = terminal.result || {};
      return { bytes: png, mime: "image/png", width: result.width, height: result.height, result };
    },
    /** Drop the engine and its worker (the downloaded files stay). */
    unload() {
      closing ??= Promise.resolve(provider.unloadEngine(ENGINE)).catch(() => {}).finally(() => provider.terminate("picture-engine-unloaded"));
      return closing;
    },
  };
}
