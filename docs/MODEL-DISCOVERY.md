# Run-time model discovery (T2898)

John's rule (T2897, 2026-12-15): **a model added to the CDN needs no change to this app.** A model is data, an engine is code. A model for an engine the app already has must appear, download, verify and show downloaded with zero code changes; a model that needs an engine the app does not have is shown as "Not available in this version" and breaks nothing. A new engine is a one-time code addition, after which its later models are data only.

Wire contract: Infra's `/cosmoshot/infra/docs/CDN-MODEL-DISCOVERY.md` (schemas `aiofourown-cdn-catalog/1`, `aiofourown-cdn-model-discovery/1`, `aiofourown-cdn-manifest/1`).

## Files

- `chat/models/discovery.mjs` (pure): `sourceRootOf`, `readCatalogue`, `readDiscovery`, `checkManifestBytes`, `installerManifest`, `deviceFit`. No network, no storage, no global.
- `chat/models/discovery-controller.mjs`: the opt-in list, the saved list, download, cancel, check, remove, licence. Everything it needs is passed in (`getRoot`, `fetchImpl`, `storage`, `files`, `createHttpSource`, `ask`, ...).
- `chat/models/services.mjs` `loadDiscovery()` wires it to the page (OPFS folder `plc-discovered-models`, `appLocal`, `window.plcDialogs`); `chat/shell/models-page.mjs` draws the More models section; `discoveredRows` in `chat/models/models-view.mjs` is the row.
- Tests: `tests/model-discovery.test.mjs` and `tests/model-discovery-use.test.mjs` (unit, with `tests/helpers/fake-cdn.mjs`), `tests/e2e/model-discovery.e2e.mjs` (Chromium), fixtures from the live catalogue in `tests/fixtures/discovery/`.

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

## Loading

`runtime/providers/` is the read-only vendor of `model-runtime` (1.17.0 pinned, `docs/FILE-SET-WLLAMA.md` in that package). 1.17.0 added the three things the first version of this page lacked: the `language` kind of the shared installer (the controller now passes it instead of a borrowed label), a wllama load from a verified file set (`config.fileSet`: the adapter reads the GGUF from private storage, refuses it unless its size and SHA-256 are the pin, and hands it to the engine, so no second copy is made), and `host.addTier(entry)` on a running host. 1.15.0 and 1.16.0 (the speech endpoint engines) change nothing here.

The path, with no per-model code:

1. A downloaded, verified row of kind `language`, engine `wllama`, format `gguf` gets **Load** (and **Unload** while it is in memory). The row is `canUse` only when the files are all there and the browser has the features the record names.
2. `languageEntry(row, manifest, { directory })` (`chat/models/discovery.mjs`, pure) makes the `createCatalog` entry from the catalogue row and the checked manifest alone: tier key `more-<owner>-<family>-<revision start>`, `info` from the record (label, context window, output limit, size), `fileSet: { entrypoint, directory }` where `directory` is the private-storage folders the installer wrote (`plc-discovered-models/<set>`).
3. The page's `window.localModels.addDiscoveredTier` calls `host.addTier(entry)` once per page; the shipped catalogue is a hand-built object without `deriveEntry`, so `chat/models/discovered-catalog.mjs` (`withDeriveEntry`, applied in `local-models.js`) gives it the one-entry catalogue the host asks for. A tier key is never replaced; a second Load adds nothing.
4. `useDiscoveredTier` chooses the tier and loads it **under the memory manager's `chat-llm` lease**: a discovered model goes into the same language-model slot as every shipped one, so the existing `chat-llm` resident is its memory-manager resident (state, busy, estimate, unload, "One model at a time") and `acquire('chat-llm')` happens before the load. No second resident is registered.
5. Remove frees the model from memory first, then deletes its files.

A discovered tier is in the host's state like any tier but `languageRows` leaves tiers with the `more-` prefix out of the shipped lists, so the lists never mix; the row in More models is the only place that downloads, loads, unloads and removes it. The host itself never installs, verifies, repairs or removes such a tier (`file-set-managed`): the page's file-set host owns the files.

Not applied yet: `engineConfig.sampling` and `maxOutputTokens` are validated and kept in the row's record but are not applied to a chat. A discovered tier chosen in one session is not restored on the next start (the tier is added again when the person presses Load).

## What the live witness found, and the fix

The first live run (`tests/e2e/model-discovery-live.e2e.mjs`, a real browser against the real CDN) downloaded and loaded the SmolLM2-360M row, but sending a message threw `RangeError: unknown tier more-...`. The sender (`chat/core/sender.mjs` `captureExecution`) asks `window.localModels.artifactFor(tier)` for the selected tier; `modelArtifact` in `local-models.js` asked the SHIPPED catalogue for its files, which does not know an added tier. Also, loading left `window.localModels.mode` at `'api'` when the app had been in provider mode. The fix is generic and names no model: `withDeriveEntry` (`chat/models/discovered-catalog.mjs`) keeps each one-entry catalogue it derives for `host.addTier` and answers `tierFiles(key)` from it, so the page catalogue gives the pinned files of any added tier, the same ones the host loads; `useDiscoveredTier` switches the app to local mode after a successful load, as the Settings buttons do for a shipped tier. Tests: `tests/model-discovery-artifact.test.mjs` (two different models, fails before the fix) and `tests/e2e/model-discovery.e2e.mjs`, which now sends a chat message through the UI after each Load and reads the stub engine's reply bubble for two models. A model-runtime change is not needed.

## Proven and not proven

Proven here with fakes: the reader, the pin check, the unavailable cases, redirect and origin refusal, the offline list, and in Chromium a model the app has no pin for (served by a fake CDN) appearing, asking, downloading, being verified byte for byte into OPFS, showing downloaded, surviving an offline reopen and being removed, with no code change. Loading is proven with fakes: `tests/model-discovery-use.test.mjs` (the real model host, a fake CDN and private storage, the SmolLM2-360M fixture row becoming a tier with its pinned 229,733,280-byte GGUF) and, in Chromium, `tests/e2e/model-discovery.e2e.mjs` (Load, the engine handed the verified file, the memory manager loaded, a second model with no code change, Unload, Remove). The engine there is a stub. Not proven: a real model from the live CDN (the witness is the SmolLM2-360M row Infra published), real generation on a real GGUF, real Safari or a phone, a download of hundreds of megabytes.
