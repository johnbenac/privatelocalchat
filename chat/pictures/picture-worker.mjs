// The worker that draws a picture on this device: model-runtime's Tiny SD adapter (runtime/providers/image-tiny-sd.mjs) over the files the installer kept in this browser's
// private storage (chat/models/image-files.mjs), with the ONNX Runtime this app serves (chat/pictures/picture-runtime.mjs). It talks the shared host protocol
// (runtime/providers/worker-entry.mjs, client.mjs) once it has been told to start, and refuses with a plain code when this browser cannot draw.
//
//   page -> { type: "init" }                      then the host protocol (load-engine, invoke "generate-image", unload-engine)
//   page <- { type: "init-refused", code }        no-webgpu | no-shader-f16 | not-downloaded | init-failed
//
// Each model file is read and checked against its pin as the engine asks for it; the unet, kept as two parts, is joined and checked whole by the adapter (readGraph).
import { createEngineRegistry } from "../../runtime/providers/registry.mjs";
import { registerTinySd } from "../../runtime/providers/image-tiny-sd.mjs";
import { startHostWorker } from "../../runtime/providers/worker-entry.mjs";
import { setIdOf } from "../../runtime/providers/file-set-installer.mjs";
import { createOpfsFileSetStore, hasher, sha256Hex } from "../models/image-files.mjs";
import { tinySdManifest } from "../models/image-manifest.mjs";
import { loadPictureRuntime } from "./picture-runtime.mjs";

const corrupt = (message) => Object.assign(new Error(message), { name: "SourceError", code: "cache-corrupt" });

/** The verified reader the adapter asks for: a whole file is checked here; a part of a joined file only by size, because the join is checked whole. */
export function createVerifiedReader({ files, manifest, digest = sha256Hex }) {
  const setId = setIdOf(manifest);
  const partOfJoin = new Set((manifest.view?.joins ?? []).flatMap((j) => j.parts));
  return async (artifact, { signal } = {}) => {
    signal?.throwIfAborted();
    const bytes = await files.read(setId, artifact.name);
    if (!bytes) throw corrupt(`${artifact.name} is not on this device. Download the model again.`);
    if (bytes.length !== artifact.bytes) throw corrupt(`size mismatch for ${artifact.name}: ${bytes.length} bytes, the manifest says ${artifact.bytes}`);
    if (!partOfJoin.has(artifact.name) && await digest(bytes) !== artifact.sha256) throw corrupt(`checksum mismatch for ${artifact.name}`);
    return bytes;
  };
}

// a large buffer is hashed in pieces, so no second copy of it is made
const hashBytes = async (bytes) => { const h = hasher(); for (let i = 0; i < bytes.length; i += 16 << 20) h.update(bytes.subarray(i, Math.min(bytes.length, i + (16 << 20)))); return h.digest(); };

async function init(event) {
  if (event.data?.type !== "init") return;
  self.removeEventListener("message", init);
  const refuse = (code) => { self.postMessage({ type: "init-refused", code }); self.close(); };
  try {
    if (!self.navigator?.gpu) return refuse("no-webgpu");
    const adapter = await self.navigator.gpu.requestAdapter();
    if (!adapter) return refuse("no-webgpu");
    if (!adapter.features.has("shader-f16")) return refuse("no-shader-f16");
    const manifest = tinySdManifest();
    const files = createOpfsFileSetStore();
    const setId = setIdOf(manifest), have = new Map((await files.list(setId)).map((f) => [f.name, f.bytes]));
    if (manifest.descriptor.artifacts.some((a) => have.get(a.name) !== a.bytes)) return refuse("not-downloaded");
    const registry = registerTinySd(createEngineRegistry(), {
      manifest, hashBytes, readVerified: createVerifiedReader({ files, manifest }),
      loadOrt: (_manifest, { signal } = {}) => loadPictureRuntime({ sha256Hex, signal }),
    });
    startHostWorker(registry, { providerId: "plc-picture-host", lockPrefix: "plc-picture-host-" });
  } catch {
    refuse("init-failed");
  }
}

if (typeof globalThis.WorkerGlobalScope === "function" && globalThis instanceof globalThis.WorkerGlobalScope) self.addEventListener("message", init);
