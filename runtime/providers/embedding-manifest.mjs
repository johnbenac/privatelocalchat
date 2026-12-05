// SPDX-License-Identifier: AGPL-3.0-only
// The pins of the one embedding model this package describes (T910): MongoDB/mdbr-leaf-ir, int8 ONNX, unchanged. The same six files, sizes and SHA-256 digests as Private Local Chat's
// ops/cloudflare/memory-models.json (set 79cbff1e617b319a, verified in the page by its T900), by name relative to the model folder. Where a file is fetched from is the consumer's source list.
export const LEAF_IR_ID = "MongoDB/mdbr-leaf-ir";
export const LEAF_IR_REVISION = "4262131b32c3182bd06e67e92ae69d7bd66e0c5c";
/** Memory the engine asks the shared budget for. An ESTIMATE from one Node 20 run (resident set grew 265 MB with ONNX Runtime Web, the six files held in memory and a batch of eight 128-token texts), NOT a browser or phone measurement (docs/EMBEDDING-FAMILY.md). */
export const LEAF_IR_NEEDS = Object.freeze({ steadyBytes: 256 * 1024 ** 2, peakBytes: 320 * 1024 ** 2, group: "embedding" });
export const LEAF_IR_QUERY_PROMPT = "Represent this sentence for searching relevant passages: ";
export const LEAF_IR_LIMITS = Object.freeze({ maxTexts: 64, maxChars: 2000, maxBatch: 8 });
export const LEAF_IR_DIMENSION = 256;
export const leafIrFiles = Object.freeze([
  Object.freeze({ path: "config.json", role: "config", bytes: 829, sha256: "258407cfa27c7e1e502a9c312abebb4f5241bf226972ffc366287f370a3567f1" }),
  Object.freeze({ path: "tokenizer.json", role: "tokenizer", bytes: 711661, sha256: "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0" }),
  Object.freeze({ path: "tokenizer_config.json", role: "tokenizer-config", bytes: 1529, sha256: "46ac231e9b955a8af80fc7f23a0ecc65b524f1df84a02c2c82cbca354fb207b4" }),
  Object.freeze({ path: "special_tokens_map.json", role: "special-tokens", bytes: 732, sha256: "5aa43c2f985a25296d5a5ce621c2f77376ca8091a47993c492fd5460b895b140" }),
  Object.freeze({ path: "onnx/model_quantized.onnx", role: "model", bytes: 220597, sha256: "8c08cb4ecc00bad721b117a85738c537ceb9b85b3eedc52d9c6906fddaa55718" }),
  Object.freeze({ path: "onnx/model_quantized.onnx_data", role: "model-data", bytes: 22954752, sha256: "e77ea96a124230e23e5bac8e26c3ffe5410154973d8635673fa0220b06c13f8b" })
]);
