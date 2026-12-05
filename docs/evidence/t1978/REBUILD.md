# T1978 / T1161 stage 2: native rebuild from upstream (what is and is not reproducible)

Toolchain: emsdk 4.0.20 on Boiler (`emcc` 4.0.20, release commit 6913738e...; the manifests name
`4.0.20-git` c387d7a7..., so the compiler build differs by commit). Script: `ops/native/t1978-rebuild.sh`.

## Sources fetched (all on Boiler, `/var/tmp/t1978-build`)

| input | revision | note |
| --- | --- | --- |
| wllama (ngxson) | tag 3.5.1, 766d28e03eeac044fe055327d06b83d3f9b84544 | the vendored worker names `wllama-compat@3.5.1` |
| llama.cpp | submodule dd4623a74f0c85e6b1dd9ee99a92b9c67cac3708 | same commit as the model quant note in RUNTIMES.md |
| emdawnwebgpu_pkg | Dawn v20260317.182325, zip sha256 8dcae86c630d7657... | the package that upstream 3.5.1 itself downloads; the pinned package version is not recorded in the manifest |

## baseSourceSha256: no file matches

Upstream (first 16 hex) against the manifest pin: `CMakeLists.txt` 0a9aa230 vs c52c9029; `cpp/wllama.cpp` 5747ea9c vs c3da9bff;
`cpp/wllama-context.h` 2117ce70 vs 1aa52f2a; `common/common.cpp` 8ed6ce39 vs e3d38393; `server-context.cpp` 6fe05a2b vs fd633652;
`ggml-backend.cpp` a96b5437 vs 6dcf439d; `ggml-webgpu.cpp` 177101d3 vs 70062cc4. Absent upstream: `cpp/wllama-build-id.h`,
`cpp/checkpoint-diagnostics.cpp`, `scripts/patch_native_action_guard.mjs`. So the pinned tree is a fork of upstream with
local work (a flight recorder, PRODUCT_SLIM and initial-memory CMake options, the 69/23-field load wire, a larger
`ggml-webgpu.cpp`: 4583 lines upstream against about 5850). The tail-diagnostics and owner-cleanup patches need that fork; the
owner patch cannot apply. The two queue hunks of `production-queue-bound.patch` do apply to upstream at offset -805, which is
what the new upstream-relative patches use. A byte-identical rebuild of the retained v1q or of the shipped D is not possible
from upstream; the missing pieces (fork source) are what John or the original builder must supply.

## Variants built (upstream, compat, WebGPU, no JSPI, Asyncify; Boiler, nice, one at a time)

Flags: those of upstream `scripts/docker-compose.yml` compat build (`WLLAMA_COMPAT=ON`, `LLAMA_WASM_MEM64=OFF`,
`GGML_WEBGPU=ON`, `GGML_WEBGPU_JSPI=OFF`), no padding, no instrumentation, upstream 128 MiB initial memory.

| variant | patch | wasm bytes | wasm sha256 |
| --- | --- | --- | --- |
| base (upstream defaults: unbounded, batch 64) | none | 14,190,660 | f794e2bce0febc85528757bcba7233e9bf2085274033dd1a0a54273b04c4f8f0 |
| prod (shipped policy equivalent: bound 2, batch 32, drain at every graph end) | `t1978-up-queue-prod.patch` | 14,191,127 | 546fc27584f4611f915363d89b06d7de3298f3d1f169a146a37008065e962bab |
| e2 (cumulative accounting, no per-graph drain; bound 2, batch 32) | `t1978-up-queue-e2.patch` | 14,190,642 | 625fb74f7e4e97394d6374cec961bce245dd26f9b91273141e74638483141516 |

`wllama.js` (Emscripten glue) of all three: 011e11f2c2a4a94d1764a4f45993e01ae5c48f72d78d59464972b26606afd6ac (166,823 bytes;
the same file because only native code differs). Outputs stay on Boiler in `/var/tmp/t1978-build/out/<variant>/`.

Both patches read `PLC_WEBGPU_MAX_INFLIGHT` (0 = unbounded; default 2) and `PLC_WEBGPU_SUBMIT_BATCH` (default 32) from the
Emscripten `ENV`, as the T1161 dev build does, so one binary serves every arm: E1 is `prod` with batch 64, E3 is `e2` (or
`prod`) with bound 8. Both drain the queue before the backend is freed (the drain-before-destroy rule). In `e2` the bound
counts batches submitted since the last completed wait, across graphs; a wait covers everything submitted before it.

## Comparison with the vendored files

| artifact | bytes | sha256 (first 16) |
| --- | --- | --- |
| vendored compat.wasm (D, padded, shipped) | 20,661,345 | e7aa8820a87ad1bd |
| vendored default.wasm | 7,790,185 | b72350ef4391729 |
| upstream base (this work) | 14,190,660 | f794e2bce0febc85 |

Retained v1q compat (A, c1db216b..., 14,406,497 B per the stage 1 report) is 215,837 bytes larger than upstream base; the
fork adds the diagnostics, the product-slim configuration and a different `ggml-webgpu.cpp`. Padding (51 bodies to 160,000 B)
adds about 6.2 MB to a build; this work applies none.

## Deviations that make these variants unfit to ship or to compare absolutely

1. Source: upstream, not the pinned fork (above). The ggml-webgpu code is upstream's at dd4623a, which differs from the fork's.
2. Wire: upstream 3.5.1 glue is not the 69-request/23-response field protocol of the vendored `wllama.js` wrapper; these
   wasm files are not drop-in for the app's wrapper. They are for a harness that talks to their own `wllama.js` (the
   upstream compat wrapper), or for a queue-policy benchmark on the same binary.
3. No checkpoint/flight counters, so the `webGpuQueue` attestation of `t1161-bench.mjs` is absent (the bench needs the
   counters or an equivalent; a small `plc_webgpu_queue_counters` export can be added to the upstream patches).
4. Compiler: 4.0.20 release 6913738e, not c387d7a7. Dawn package: v20260317 (the pin is unknown).
5. Not run: no model load, generation or memory check was done on any variant. Stage 2 benchmarking is a later Infra window.
