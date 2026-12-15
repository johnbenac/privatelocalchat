// The pinned file set of the on-device image model, Tiny SD (Tiny Stable Diffusion, ONNX for WebGPU). Every file is checked against these sizes and SHA-256 values before
// it is kept (the shared file-set installer, runtime/providers/file-set-installer.mjs). The set is published on the programme's data CDN in a folder keyed by the pinned
// revision (docs/IMAGE-GENERATION-PLAN.md section 1, docs/CDN-POPULATION.md); the app asks the configured model source for it (docs/APP-CONFIG.md), never a named host.
//
// The same pins are in model-runtime's manifests/image/tiny-sd-onnx-webgpu.json (the package vendored here, runtime/providers, ships no manifest file, so PLC keeps its own record
// of what it asks for, as it does for the voices). tests/image-manifest.test.mjs compares the two when the sibling checkout is present. The three ONNX Runtime files of that
// manifest are application code, not data: they are not on the CDN and are not part of this set (the engine load, T1595 and T1596, brings them).
//
// The unet is stored as two parts (the CDN keeps one object under a size limit) and joined at read time; the installer checks the parts and then the whole against `joins`.
// Licence: CreativeML Open RAIL-M. Its text travels as LICENSE.md beside the weights and its notice is shown where the model is offered (John's decision of 2026-11-30, T911).
import { appConfig } from "../../runtime/providers/app-config.mjs";
import { manifestFromDescriptor, rightsForLicence, mediaOf } from "../../runtime/providers/manifest-view.mjs";

export const TINY_SD_REF = "tiny-sd-onnx-webgpu";
export const TINY_SD_REVISION = "bcb34e52bbb548d5d4bbb3b210c9fa1cd248a9ed";
export const TINY_SD_FOLDER = "Tiny-SD-ONNX-WebGPU/" + TINY_SD_REVISION + "/";
export const TINY_SD_LABEL = "Tiny SD";
export const TINY_SD_LICENCE = "CreativeML Open RAIL-M";
export const TINY_SD_LICENCE_FILE = "LICENSE.md";

const FILES = Object.freeze([
  ["text_encoder/model.onnx", "model", 246323042, "a69bb1de280181343ad0920b41cf289e52ac70dbd6083f0ed0d6371fb9d2f29c"],
  ["unet/model.onnx.part1", "model", 323668213, "587762d24a81cc38ee6f33ec4d895e0cd3f8700b21da7d53f2998e7d7bae011f"],
  ["unet/model.onnx.part2", "model", 323668213, "b9bcb4e660d787201faa33f03e0d0f95467307d6fa4dfaee15e0157586ec7e8c"],
  ["vae_decoder/model.onnx", "model", 198078716, "9883e574be18d9d616881e921eed5d5d22d0f8157b2872356f9536783dc8d86f"],
  ["tokenizer/vocab.json", "tokenizer", 1059962, "e089ad92ba36837a0d31433e555c8f45fe601ab5c221d4f607ded32d9f7a4349"],
  ["tokenizer/merges.txt", "tokenizer", 524619, "9fd691f7c8039210e0fced15865466c65820d09b63988b0174bfe25de299051a"],
  [TINY_SD_LICENCE_FILE, "licence", 14385, "be351ebe7ac01bcdbb018639aadcfd38f136b7dc3f2a3d4d3a24db51d1b210ef"],
]);
const JOINS = Object.freeze([{ name: "unet/model.onnx", bytes: 647336426, sha256: "6bc30ad741a7de7c19f5ee4fa3c7298dfd6fa7308c16d144b5e321fe7810760f", parts: ["unet/model.onnx.part1", "unet/model.onnx.part2"] }]);

/** Where the files live: the configured model source plus the pinned revision's folder (read when asked, so a copy's own configuration is honoured). */
export const tinySdBaseUrl = () => appConfig().modelRoot() + TINY_SD_FOLDER;

/** The manifest ({descriptor, view}) of the set, in the shape the shared file-set installer reads. `files` and `joins` are for tests that shrink the set. */
export function tinySdManifest({ files = FILES, joins = JOINS, label = TINY_SD_LABEL, revision = TINY_SD_REVISION } = {}) {
  const descriptor = {
    resource: { id: "resource:model/" + TINY_SD_REF, kind: "inert", class: "model-resource", revision, label },
    artifacts: files.map(([name, role, bytes, sha256]) => ({ name, role, sha256, bytes, mediaType: mediaOf(name) })),
    runtime: { engine: "tiny-sd", version: "onnxruntime-web/1.31.1" },
    requires: [{ profile: "provisional/cap/webgpu", version: "1", need: "required" }],
    rights: { ...rightsForLicence(TINY_SD_LICENCE), attribution: "danyalmalik/tiny-sd-ONNX-WebGPU, converted from segmind/tiny-sd" },
  };
  return manifestFromDescriptor(descriptor, {
    engine: "tiny-sd", adapter: "tiny-sd",
    needs: { webgpu: true, shaderF16: true, opfs: false, threadsBasis: "not stated" },
    io: { inputs: ["prompt"], outputs: ["image/png"] },
    joins: [...joins],
  });
}

/** Total bytes the installer fetches (every file of the set, the unet counted by its parts). */
export const tinySdDownloadBytes = (manifest = tinySdManifest()) => manifest.descriptor.artifacts.reduce((n, a) => n + a.bytes, 0);
