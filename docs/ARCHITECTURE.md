# How this app is put together

A static, no-framework browser app: one HTML page, ES modules, no build step for the code itself (`scripts/build.mjs` only copies, versions and checksums). This page is how the app is put together **now**; `docs/RESTRUCTURE-PLAN.md` is where it is going and what is left. This page says where things live and how they talk, so a new feature has an obvious place. Written 2026-11-03 and kept in step with the code: since then the lock, dialogs, voice call and model services have been taken out of `index.html`, the hook arrays became one event list, and `chat/` was grouped into feature folders.

## Three layers

1. **Pure modules** (no DOM, everything the browser provides is passed in). They read on their own and are unit-tested in plain Node.
   `runtime/voice-loop/session.mjs` (call turn-taking), `chat/voice/voice-choice.mjs` (voice picker), `chat/characters/character-package.mjs` (review of a rich character package from a file or a bounded link: validation, structured preview, capability report; it never writes, fetches or admits), `runtime/memory-manager.mjs`, `chat/models/models-view.mjs`, `chat/roberta/intent-router.mjs`, `chat/provider/endpoint-tokens.mjs`, `chat/provider/endpoint-urls.mjs`, `chat/provider/endpoint-options.mjs`, `chat/provider/api-formats.mjs` (request, stream and model-list logic for Chat Completions, Responses and Anthropic Messages), `chat/connection/connection.mjs` (online/offline state and the sentence for each refusal), `chat/connection/offline-facts.mjs` (what the checklist is built from), `chat/connection/private-mode.mjs` (a guess whether the window is private, from what it refuses), `chat/core/toast-timing.mjs` (how long a toast stays), `runtime/offline-readiness.mjs` (the offline checklist), `chat/markdown.mjs`, `chat/crypto.mjs`, the provider layer in `runtime/providers/` (including the shared preparer `prepare-device.mjs`: one-press download, resume, load and check, with storage, intent key, tiers and lock name passed in by `local-models.js`).
2. **Feature modules** (own the DOM of one feature). Each is a `createX({...everything it needs...})` function that the page calls once; it returns a small object. They receive what they need as arguments instead of reaching into the page's variables. `chat/shell/` rearranges the page's own controls, so it is handed them by name (`app.parts`, with `app.models`, `app.dialogs`, `app.build`, `app.lock`) and asking for a part the page did not provide is an error.
   `chat/lock/lock.mjs` (app lock and the not-locked reminder), `chat/documents/documents-ui.mjs` (attach, read, cite, the library) and `chat/documents/drafts.mjs` (save as a file, the draft editor), `chat/assistant/assistant.mjs` (preferences, presets, memory, exact tools), `chat/voice/voice-ui.mjs` (speech services, Listen, dictation, the Dictate and Voice call buttons, voice notes), `chat/voice/live-capture.mjs` (live speech capture with the chosen recogniser), `chat/call/call.mjs` (the voice call screen: orb, status, model chips, message list, stall notice), `chat/models/services.mjs` (the memory manager, the shared embedding model, the voice choice and the image model's files, created once), `chat/dialogs.mjs` (modal dialogs), `chat/shell/` (rail, panel, Settings, pickers, search overlay), `chat/transfer/transfer-ui.mjs` (the dialogs) and `chat/transfer/transfer-glue.mjs` (what they are given, settings links and files, the address parameters), `chat/roberta/roberta-ui.mjs`, `chat/models/memory-offer.mjs`, `chat/roberta/roberta-glue.mjs` (Roberta's page wiring), `chat/context/context-ui.mjs` (context meter, summary divider), `chat/core/page-chrome.mjs` (toast, About, sidebar, popup menus), `chat/core/messages-view.mjs` (the messages on screen: bubbles, scrolling, the start screen, the setup card), `chat/core/sender.mjs` (sending, streaming a reply, a bubble's own buttons), `chat/core/thread-state.mjs` (load, save, create, select, rename, export a conversation; whether the chat can send), `chat/provider/provider-settings.mjs` (endpoint, saved tokens, model list and refresh, theme, clear and import settings: they share one `config`), `chat/history/history-io.mjs` (history export, import, checking a saved backup, clear; reading a file is apart from applying it, and `chat/transfer/backup-contents.mjs` is the pure reader of a backup's parts), `chat/list/conversation-list.mjs` (the list, projects, a conversation's menu), `chat/storage/storage-ui.mjs` (Storage screen, backup reminder), `chat/transfer/backups.mjs` (protected backups), `chat/connection/connection-glue.mjs` (the connection state, the offline checklist's facts and its fixes; read as `plcApp.offline` by the shell: the connection note `chat/shell/connection-note.mjs` (a plain sentence above the composer, not a pill) and Settings > Models > Ready for offline use `chat/shell/offline-section.mjs`, both drawn with `chat/shell/offline-checklist.mjs`). `chat/events.mjs` (the event list) is shared plumbing for all of them.
3. **The host page**, `index.html`: boot, the chat core (threads, sending, streaming, rendering), and the glue that creates the feature modules and hands them what they need. It is still large (about 1,260 lines, most of it one script) and is being shrunk one feature at a time: **move a feature out by turning its block into `createX({...})`, passing in what it used from the page, and replacing outside uses with the returned object.** The lock, the dialogs and the voice call are the worked examples: `createCall(host)` in `chat/call/call.mjs` lists the page's capabilities it needs in its header comment, which is the pattern to copy.

   What is still in the page, in what order it comes out, and what is done: `docs/RESTRUCTURE-PLAN.md`.

Recorded-audio transcription uses the existing model host alongside its text
engines. `chat/voice/local-transcription-ui.mjs` reads an explicitly selected
WAV and calls the `localModels.transcribeRecording` action. The PLC worker in
`runtime/transcription/plc-model-host.worker.mjs` registers the shared Whisper
adapter and negotiates its budget. Its file reader only caches verified model
artifacts. Live speech input (dictation, the voice call, voice notes, Roberta)
listens through one entry point, `chat/voice/live-capture.mjs`
(`docs/LIVE-CAPTURE.md`): the person chooses in Settings > Models > Speech
input between the browser's recogniser (the default) and downloaded Whisper on
this device, stored as `plc.speechInput.v1` by `chat/voice/speech-input-choice.mjs`
and driven by `chat/voice/speech-input.mjs`. Neither stands in for the other.

The optional selected mailbox uses a native loopback bridge and a browser
review dialog. Its local effects are owned by the receiving encounter and
are filtered through the scoped context composer before an explicit private
on-device question. Reports sealed into a file or sent to the operator's
private endpoint reach the same receiving encounter through a second bridge
module and their own store (`private-transfer-*`); the pair key and grant stay
in the Node process. See [selected experience exchange](EXPERIENCE-EXCHANGE.md).

## How features talk to each other

These are the official connection points; anything else is a bug waiting to happen.

**The event list, `chat/events.mjs`** (a feature adds a listener with `events.on(name, fn)`; the chat core and features fire events by name; a name that is not in the list is an error, so a typo fails at once). The table at the top of that file is the official list:

| Event | Fires | For |
|---|---|---|
| `thread:selected` | `emit(thread)` | a conversation was shown: stop speech, close the canvas, refresh presets |
| `send:before` | `emit()` | a message is being sent, before the composer is read (dictation stops here) |
| `send:intercept` | `intercept(text, thread)` | answer without the model; a listener returns `true` when it handled it (Roberta's slash commands) |
| `prompt:ready` | `emitAwait(message)` | a user message before it is kept or edited: exact tools rewrite it, the voice call marks it |
| `context:collect` | `collect(thread, view)` | add to what the model is told; each listener returns `{ preamble?, attachmentText?, sources? }` |
| `reply:start` / `reply:text` / `reply:end` | `emit(...)` | a reply began, grew (the voice call speaks it as it is written), finished |
| `connection:changed` | `emit(info)` | the app went offline, came back, or is online again (`info.state` is `online`, `offline` or `back`): the connection note, offline-aware controls and the one-time hints |
| `vault:unlocked` / `vault:locked` / `vault:write-failed` | `emit(info)` | the encrypted vault was turned on or opened, was locked or turned off, or could not store a change (`info.message`): the lock button, the security dialog and a warning toast. Fired from the page, which turns the vault store's window events into these |

`emit` never lets one listener's error stop the others (it is logged); `emitAwait`, `collect` and `intercept` wait for each listener in turn and let errors through. `messageDecorators` and `messageActionHandlers` (extra buttons on a message) are separate, because they shape rendering rather than moments.

**Window globals** (each has one owner; modules outside the page use these instead of importing the page; the development-only `__plcDebug*` hooks are stripped from production builds):

| Global | Owner | Purpose |
|---|---|---|
| `plcApp` | `index.html` | the facade the shell uses: threads, open library/help/share, attach files, `loadVoice()`, `loadMemory()`, `getEmbedder()`, `lock`, `offline` (connection state, offline checklist, fixes), `openLockSettings()`... |
| `plcShell` | `chat/shell` | open Settings or search from outside |
| `plcDialogs` | `index.html` (set from `chat/dialogs.mjs`) | `confirm`, `alert`, `copyText`, `open` (the titled dialog the others are built on) for modules that cannot be handed the dialogs |
| `localModels` | `local-models.js` | the model-host controller: chat model state, `view`, actions (`ensureReady`, `freeMemory`, `setMode`, `saveRuntime`...), `offlineApp` (what the service worker reports about the saved app and runtime files; fires `offline-status` on the window) |
| `APP_BUILD` | `build-info.js` (written by the build) | the commit, version and environment of this copy of the app; the module location comes from it |
| `__plcBooted` | `index.html` | set when start-up finished; the head script's failure banner reads it |
| `plcMemoryReady`, `plcOneAtATime` | `index.html` (published from `chat/models/services.mjs`) | the memory manager promise, and a flag it keeps for `local-models.js` |

## Models and memory

The Whisper speech recognition files (`runtime/transcription/`) are a fourth kind: saved on the device only by the person's own Download (Settings > Models > Speech input), loaded into memory only while a clip is recognised (they register as the resident `whisper-recognition` for that time, so "One model at a time" applies) and released afterwards.

The on-device image model (Tiny SD, `chat/models/image-model.mjs`, Settings > Models > Other models) has files and a row and is a **resident** of the memory manager (`image-resident.mjs`: state, isBusy, unload, the published peak as an advisory estimate, `use(work)` acquires the device first; registered by `loadImageModel()` in `services.mjs`), but nothing loads the engine in this version (T1596 draws and gives it the loader); its row is `imageRows` in `models-view.mjs`, and its files are kept by the shared file-set installer over OPFS.

Three kinds of model sit in memory: the chat model (`local-models.js` over `runtime/providers/`), downloaded voices (`chat/voice/voice-engine.mjs`, picked through `chat/voice/voice-choice.mjs`) and the small embedding model (`chat/embedding/embedder.mjs`). `runtime/memory-manager.mjs` is the one place that knows what is loaded; with "One model at a time" on it unloads the others before one is used. `chat/models/models-view.mjs` gives every model the same row shape and the same state words, which Settings > Models, both composer menus, the storage screen and the call screen's chips all use. See `docs/MODEL-MEMORY-PLAN.md` and `docs/MODEL-UI-PLAN.md`.

## Where things live

```
index.html              host page: boot, chat core, glue
local-models.js         the chat model controller (window.localModels)
conversation-messages.mjs  how a thread becomes the messages sent to a model
runtime/                model hosting, downloads, memory manager, voice advice
runtime/providers/      the on-device model runtimes (WebLLM, wllama) behind one client; a read-only copy of the package model-runtime (vendor.lock.json), changed only in /cosmoshot/model-runtime; vendor/ holds the pinned runtimes and the two WebLLM model libraries (served by the app, not the model source)
chat/                   features, one folder each (below); the files left at the top are shared by several:
                        context, crypto, dialogs, events, icons, markdown, search, storage-check, stream, threads, tools, and the stylesheets (page.css is the page's own)
chat/voice/             speech, the voice engines (Kitten, Kokoro), voice choice, voice notes and recorder, playback, text preparation, voice-session logic
chat/meeting/           the live meeting adapter (T2372, MT2): admission, capture sources, scoped posts and promotion through injected control, media, track and operation ports; pure, not yet wired into the page
chat/call/              the voice call screen and its sounds
chat/assistant/         preferences (prefs-store.mjs is the one writer of plc.prefs.v1), presets, memory and the exact-answer tools; importing a reviewed preset file or link (preset-candidate.mjs reads and admits, preset-import.mjs is the review box, preset-store.mjs is the locked writer for every preset change, including backup restore, with the shared single-key write scope and a digest record in plc-presets-coord: docs/PRESET-IMPORT.md)
chat/encounters/        who said what in each conversation (docs/ENCOUNTERS.md): the ledger records and rules (records.mjs), the patch of one tab's changes onto the stored chats (thread-patch.mjs), the events a change makes (thread-events.mjs), the one locked writer of chatThreads and plc.encounters.v1 together (thread-commit.mjs, ledger-store.mjs), the durable digest record that proves a tab's view of both is fresh before it writes (coordination.mjs, IndexedDB `plc-encounters-coord`), the vault-mode writer that projects the ledger into typed per-owner records (typed-store.mjs), the feature and the app-internal facade a later receiver calls (encounters.mjs, read as window.plcApp.encounters)
chat/characters/        rich character packages: the pure bounded package reader and structured preview (character-package.mjs), the one route-independent intake port every package enters by (intake-port.mjs: file, link, store, catalogue, peer; the source is provenance only; a discovery listing's rich package arrives by the catalogue source via chat/assistant/resource-open.mjs), the shared authored-profiles package in vendor/ is the validator, see SOURCE.json) the durable write scope (write-scope.mjs: the vault's write mode, or a checked compare-and-swap while the vault is off) the conflict-safe store (character-store.mjs: injected storage and Web Locks, one key `plc.characters.v1`, memory-only for a temporary chat), local resource files (character-resources.mjs), plain wording (character-describe.mjs) and the review and library UI (characters-ui.mjs, created by the page; docs/CHARACTER-PACKAGE.md, docs/CHARACTER-STORE.md, docs/CHARACTER-UI.md). Prepared interactions use a data interpreter and the admitted-store port, then the bound sender on an explicit model exit (docs/PREPARED-INTERACTION.md).
chat/channel/           the channel client for exchanging messages with a running mind through Sonalon's message handoff contract (client.mjs, docs/CHANNEL-CLIENT.md): a pure module; the HTTP binding is `http-transport.mjs`; `chat/mind/` is what wires it into the page.
chat/roberta/           the phone-menu robot: menu engine, content, intent router and its vectors, on-screen front desk
chat/embedding/         the small matching model (used by Roberta and by search): embedder, config, model description
chat/documents/         attachments: reading, storing (IndexedDB), PDF text, retrieval, images
chat/pictures/          pictures drawn locally or explicitly requested from a service (docs/IMAGE-GENERATION-PLAN.md, T1596 and T1597): `pictures-model.mjs` (pure: the picture record a message keeps, its limits, which documents the chats keep alive, the words), `pictures.mjs` (the feature: the Draw panel, the drawing in the chat with Stop, the picture in its message, delete; joins through `plcApp`, the shell registry's `plus`/`explore` entries and `messageDecorators`), `picture-engine.mjs` (the page's side of the engine: the resident's `loadEngine`), `picture-worker.mjs` (model-runtime's Tiny SD adapter in a worker over the OPFS files), `picture-runtime.mjs` (the pinned ONNX Runtime in chat/vendor/onnxruntime-web/, fetched only to draw); the bytes are documents of kind `picture` in chat/documents/
chat/transfer/          moving things in and out: share, QR, settings transfer, other chatbots' exports, answer export, the public pages script
chat/models/            file-turns.mjs decides who uses the model files next (what the person presses waits for the app's own look at the files, never the other way round); model services (memory manager, shared embedder, voice choice, image model) and the one vocabulary for model rows; the image model: `image-manifest.mjs` (the pinned Tiny SD set), `image-files.mjs` (OPFS store and model-source reader for the shared file-set installer), `image-model.mjs` (choose, download, check, remove), `image-resident.mjs` (its memory-manager resident; no drawing yet: T1596); `model-file-export.mjs` (save the file of an installed one-file model, checked, with its licence text); run-time model discovery (`docs/MODEL-DISCOVERY.md`): `discovery.mjs` (pure: the closed schema, the manifest pin check, device-fit words) and `discovery-controller.mjs` (the opt-in More models list: read the catalogue of the configured model source, verify and download through the shared file-set installer)
chat/mind/              a conversation with a mind on this computer (docs/MIND-CONVERSATION.md): the thread kind with its own screen (mind-screen.mjs), setup (mind-setup.mjs), the pure view-model (mind-model.mjs), the channel client's bookkeeping (mind-store.mjs, key `plc.mind.v1`), the tab's access token for a relay (relay-token.mjs, session key `plc.mind.relayToken.v1`) and the controller (mind.mjs). The channel client's two transports are in `chat/channel/` (`http-transport.mjs` on this computer, `relay-transport.mjs` through a relay). It joins the page only through `window.plcApp`, the `thread:selected` event and the shell registry (`plus` and `explore` entries)
chat/lock/              the app lock and the not-locked reminder
chat/vault/             the encrypted vault: keys and the append-only log (vault.mjs), where it lives (vault-db.mjs), the one storage interface the app uses (vault-store.mjs: appLocal / appSession), the shared exact-text durability protocol for individual keys (single-key-write-scope.mjs), which key is kept where (key-classes.mjs), the unlock screen, the compaction that follows a permanent delete so the deleted chat's key record is really removed (compaction-scheduler.mjs, docs/VAULT-COMPACTION-ON-DELETE.md). See docs/ENCRYPTION-AT-REST-PLAN.md
chat/history/           chat history in and out: export, import (with preview), clear
chat/recovery/          a sealed copy of the backup in a library service, and the devices that may read it (hosted-copy.mjs; its screens in Settings hosted-copy-ui.mjs; signing in to the site's service library-sign-in.mjs; what a person carries by hand hosted-files.mjs; docs/HOSTED-COPY.md). Loaded only when Data controls is opened, with Platform's module from vendor/hosted-copy (scripts/hosted-module.mjs); joined-chats.mjs (pure) continues a chat in place that went on on another device, only for that copy. Platform's module is handed in
chat/core/              request-record.mjs is the record a prompt keeps of each request to a connected provider (pure: its limits, joining two tabs, copies); request-recorder.mjs writes it and says it in words. conversation-core.mjs owns turn composition and staged reply lifecycle. conversation-invoker.mjs uses injected document, network and runtime ports. sender.mjs binds those ports to browser controls, events, thread persistence and the vault.
chat/provider/          the connected provider: endpoint, token per destination, model list, theme, provider catalogue
chat/list/              the conversation list, its menus and projects
chat/context/           the context meter and the summary divider; and the context composer for a receiving individual (composer.mjs pure, receiver-context.mjs the page side, character-context.mjs verifies the exact admitted character and selects eligible lore, attribution.mjs reported handles: docs/CONTEXT-COMPOSER.md)
chat/storage/           the Storage and backups screen and the backup reminder
chat/connections/       bounded identity links, coordinated plain and vault storage, and optional issuer verification (docs/CONNECTIONS.md, docs/IDENTITY-LINK-STORAGE.md)
chat/workspace/         optional Workspace connection, verified exact artifact selection, and confirmed scoped operation receipts
chat/connection/        whether the app is online, and one sentence for everything that needs a connection
chat/shell/             the app shell: rail, panel, Settings page and pickers
chat/presentation/      how a character's presentation (layout, palette, portrait, background, attribution) is described for display: `view-model.mjs` and `open-bundle.mjs` (pure: the look of one character, and opening a package through the shared validator, which is passed in), `explain.mjs` (plain sentences), `preview.mjs` (the preview box) and `reader.mjs` (where the validator comes from: the neutral entry of the vendored package, in every build). `record.mjs`, `presentation-store.mjs` and `keeper.mjs` (the kept look of a preset, its lock-protected store, and the one owner of the key `plc.presentations.v1`) and `look-ui.mjs` (the strip under the header, the agent's message panels and the controls); the preview stores nothing, and only "Add as a preset with this look" keeps one: T706, `docs/CHARACTER-LOOK.md`, `docs/PRESENTATION-CHOICE-PLAN.md` See `docs/CHARACTER-PACKAGE-PREVIEW.md`
chat/site/              where the pages of the site that serves this copy are (the site manifest); the app links to our pages only through it
chat/vendor/            bundled third-party code (voice worker, embedding worker, pdf.js, qr)
ops/                    publishing and build tooling for models and workers (not shipped)
scripts/                the build, the local server, release verification, the e2e runner
scripts/private-room/   the independently operated direct room: pinned carry and session adapters, browser room, SQLite encounter log, and selected private turn hosts (docs/PRIVATE-ROOM.md)
scripts/room-resident/  the opt-in room resident adapter: a Sonalon resident as a room's AI individual over the mind channel, operator-held (docs/ROOM-RESIDENT.md)
run-kit/                the neutral Help and About that ship with the app (the pages of a site directory, docs/SITE-LAYER.md)
content/                data that describes the app and feeds the pages (known issues)
brand/                  logos and icons
tests/                  unit tests (fast) and tests/e2e (real browser)
docs/                   plans, evidence and procedures
```

A folder per feature. File names were kept when the files moved (`voice/voice-choice.mjs`), so searching for a file name still finds one file and the history follows the files. New code goes in the folder of its feature; a file used by several features stays at the top of `chat/`.

## Testing without ceremony

- **Always:** `npm test` (unit tests, about a minute). The pure modules are where the logic is, and these tests are cheap.
- **For the area you touched:** `npm run e2e -- <part of a suite name>` (for example `npm run e2e -- voice lock`). Suites run one at a time, because each builds `dist/` and two at once collide.
- **Before a release:** `npm run e2e` runs every suite (about ten minutes). CI runs the unit tests and the voice suites; the full browser sweep is a release check, not a per-change habit.
- **One smoke e2e per feature** is enough. Put logic in a pure module and test it there rather than through the browser.

The independently served T458 guest and host modules live under `scripts/`. See [Managed guest receiver](MANAGED-GUEST-RECEIVER.md).


## Optional connections and drawing services

A site with configured identity providers can load `chat/connections/correspondence.mjs`. It checks two signed halves against cached discovery and the local links. The links module serializes confirmation and unlink through the vault. The receipt has no role in authorization or chat routing. [Connections](CONNECTIONS.md) lists the trust and confirmation rules.

The shell sends `shell-hide` to the Models panel to clear the unsaved image key on exit. It offers a separate drawing action when an outside service is configured. `chat/provider/image-provider.mjs` binds a request to the reviewed endpoint and the current vault session. The shared runtime supplies the adapter. Both routes use the same message and picture storage after generation. Neither route can choose the other in response to an error.
