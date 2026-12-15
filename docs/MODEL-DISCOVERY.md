# Run-time model discovery (T2898)

John's rule (T2897, 2026-12-15): **a model added to the CDN needs no change to this app.** A model is data, an engine is code. A model for an engine the app already has must appear, download, verify and show downloaded with zero code changes; a model that needs an engine the app does not have is shown as "Not available in this version" and breaks nothing. A new engine is a one-time code addition, after which its later models are data only.

Wire contract: Infra's `/cosmoshot/infra/docs/CDN-MODEL-DISCOVERY.md` (schemas `aiofourown-cdn-catalog/1`, `aiofourown-cdn-model-discovery/1`, `aiofourown-cdn-manifest/1`).

## Files

- `chat/models/discovery.mjs` (pure): `sourceRootOf`, `readCatalogue`, `readDiscovery`, `checkManifestBytes`, `installerManifest`, `deviceFit`. No network, no storage, no global.
- `chat/models/discovery-controller.mjs`: the opt-in list, the saved list, download, cancel, check, remove, licence. Everything it needs is passed in (`getRoot`, `fetchImpl`, `storage`, `files`, `createHttpSource`, `ask`, ...).
- `chat/models/services.mjs` `loadDiscovery()` wires it to the page (OPFS folder `plc-discovered-models`, `appLocal`, `window.plcDialogs`); `chat/shell/models-page.mjs` draws the More models section; `discoveredRows` in `chat/models/models-view.mjs` is the row.
- Tests: `tests/model-discovery.test.mjs` (unit, with `tests/helpers/fake-cdn.mjs`), `tests/e2e/model-discovery.e2e.mjs` (Chromium), fixtures from the live catalogue in `tests/fixtures/discovery/`.

## Trust rules

1. **Where from.** The catalogue is `catalog.json` at the root of the configured model source (`appConfig().modelRoot()`, docs/APP-CONFIG.md), one folder up when that root ends in `models/` (the programme's bucket keeps `catalog.json` beside `models/`). No origin is built into the code. A catalogue that names another `origin` is refused whole; a manifest path that leaves the root is dropped; every request is made with `redirect: "error"` and no credentials, and a response that is not exactly the address asked for is refused. A catalogue entry cannot add or replace an origin.
2. **The pin.** The catalogue is the publisher-origin trust anchor. Each record carries `trust.manifestSha256`. The manifest's bytes are hashed and compared with that pin **before they are parsed**; then its identity (owner, family, revision), its licence, its file list (safe relative paths, no executable asset by extension or type, sizes and digests) and the totals the catalogue states are checked. A manifest that fails makes that one row unavailable.
3. **The files.** The shared file-set installer (`runtime/providers/file-set-installer.mjs`) checks every file's size and SHA-256 as it is written and keeps only verified files. The licence text shown before the first download is fetched separately and checked against the manifest's size and digest.
4. **Closed schema.** An unknown engine, format, kind, record field or `engineConfig` key, a value out of bounds, or `engineCapabilityVersion` above what this version knows gives an **unavailable** row, never an error. `ENGINES` in `discovery.mjs` is the table of names this version knows and whether it offers them; today only `wllama`/`gguf` (language) is offered. Turning on `webllm`/`mlc` or an ONNX speech engine later is a change to that table and to the code that reads the engine's config, once per engine.
5. **Never a code asset.** Files named or typed as script, wasm, HTML or SVG are refused; the model files are data. WebLLM libraries stay app-served (docs/APP-CONFIG.md).
6. **Opt in, offline.** Nothing is requested until the person presses Show more models (`plc.moreModels.v1`, class plain). The last verified list (raw catalogue rows and manifest texts) is kept and every part is verified again when read back; offline it is shown with its date. A list saved for another model source is ignored.
7. **Separate.** Discovered rows are never mixed into the shipped tiers and never chosen or defaulted. Rows whose `<family>/<revision>/` folder the app already ships are left out. Local mode never falls back to an API.

## What the person sees

See `docs/MODEL-UI-PLAN.md` section 12. Network: the only new requests are `catalog.json`, the manifests of offered rows, a licence file and the model files, all under the configured source root. The shipped-tier address baseline (`docs/evidence/split/model-urls-baseline.json`) is unchanged by design: discovered addresses come from the catalogue at run time and `tests/model-discovery.test.mjs` checks that every request stays under the configured root. `scripts/network-inventory.mjs` finds no new host because none is named in code.

## Loading (what is NOT done: a model-runtime change is needed)

This version downloads, verifies, keeps and removes a discovered model. It cannot yet **use** one in a chat, and it does not invent a workaround. `runtime/providers/` is the read-only vendor of `model-runtime` (1.14.1 pinned; 1.16.0 in the sibling checkout). What exists there: `createCatalog` can describe a wllama GGUF tier from a manifest and `catalogWithPrivateGguf` adds one at page start (the private-model path), but the catalogue is fixed when `createModelHost` is made, and the wllama adapter loads only from wllama's own cache (`storageOps.install` writes it by URL key), not from a file set the shared installer keeps. Needed in `/cosmoshot/model-runtime`:

1. `createFileSetHost` (and `isKind` / `createDownloadRecovery` `kinds`) accept a `"language"` kind. Today it refuses everything but `speech`, `image`, `embedding`; this code passes `"embedding"` as a pure label (`INSTALLER_KIND` in the controller) and does not use the download recovery. The label decides nothing, but it is a mislabel to remove.
2. A wllama adapter entry that loads from a verified file set: `load(config)` taking `config.fileSet = { setId, read/readStream, entrypoint }` and calling wllama's `loadModel([Blob])` (the vendored `wllama.js` has `loadModel(`) on the OPFS `File`, so no second copy is stored.
3. A way to register a tier with a running host (or a catalogue built from `window`-time data without a reload): `host.addTier(key, entry)` using `createCatalog` entries (`engine: "wllama"`, `info` from `engineConfig`: `contextWindowTokens` to `n_ctx`, `sampling` to the request defaults, `chatTemplate: "gguf-header"` meaning the GGUF's own template with `jinja: true`).

After a publish and re-pin (`/cosmoshot/tools/docs/VENDORING.md`), the remaining PLC work is a Use/Load action on the row and a memory-manager resident; the data and the rows do not change. `engineConfig.sampling` and `maxOutputTokens` are validated and kept in the row's record but are not applied to any chat today.

## Proven and not proven

Proven here with fakes: the reader, the pin check, the unavailable cases, redirect and origin refusal, the offline list, and in Chromium a model the app has no pin for (served by a fake CDN) appearing, asking, downloading, being verified byte for byte into OPFS, showing downloaded, surviving an offline reopen and being removed, with no code change. Not proven: a real model from the live CDN (the witness is the SmolLM2-360M row Infra published), real Safari or a phone, a download of hundreds of megabytes, and running any discovered model.
