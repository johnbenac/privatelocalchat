# Image generation in Private Local Chat: the product plan

Design note only (board card T1593, written 2026-12-15). Nothing here is built. It says where drawing appears, what a person controls, how a picture is kept, and what the cards T1594 to T1598 must build, with the files each will touch. Decisions that need the owner are in section 14. Where a statement is not checked against code or a measurement, it says **unverified**.

## 1. What already exists and what does not

Ready (read in the code or on the board, not re-measured here):

- The engine: `runtime/providers/image-tiny-sd.mjs` registers the adapter `tiny-sd` (kind `image`, op `generate-image`) over `runtime/providers/tiny-sd-pipeline.mjs`. A request is `{prompt, negative, steps, seed, guidance, vaeTileSize}` and nothing else (unknown keys are refused). Bounds in the code: prompt and negative at most 1000 characters, `steps` 1 to 50 (default 8), `seed` an integer 0 to 4294967295 (default 1234), `guidance` 0 to 20 (default 7.5), `vaeTileSize` 0 or 32. The result is `{width, height, sampler: "ddim-tiny-sd/1", seed, steps, vaeTileSize, timings}` plus one `image` event carrying PNG bytes. The adapter does not accept a size: the pipeline default `size = 512` is what is drawn, so **size is not a control in the first version**. It reports `progress` (`completed`, `total`) per step, takes an `AbortSignal` (Stop), and allows one invocation at a time.
- The device rules: `runtime/providers/device-policy.mjs` (`deviceVerdict`, kind `image`): no WebGPU means the kind cannot run (`no-webgpu`); everything else is an advisory (`software-adapter`, `no-shader-f16`, `buffer-limit`, `phone`, `memory-below-peak`, `memory-unknown`) and never stops a download or a load. `IMAGE_PEAK_NOTE` records a peak near 10 GB measured on one Mac with Chromium (T214); the iPhone 15 Pro `maxBufferSize` of 1 GiB was read, not run.
- The installer: the shared preparer and file-set installer (`runtime/providers/prepare-device.mjs`, `file-set-installer.mjs`) and the Tiny SD manifest with the OpenRAIL-M notice, hosted on the CDN (board T1593 note of 2026-11-30: `models/Tiny-SD-ONNX-WebGPU/bcb34e52bbb548d5d4bbb3b210c9fa1cd248a9ed/`, 7 objects, unet in two shards joined and checked by `readGraph`).

Not ready: this app has no OPFS store or CDN source wired to the file-set installer for images, no image row in `chat/models/models-view.mjs`, no image resident in the memory manager, no message part for a picture, no Draw control, and the advisory words are Brand-cleared for memory only (board note, ui_team pin 1.2.2-7e1461f). Real Safari and iPhone generation is unmeasured. `runtime/providers/` is a read-only vendor of `model-runtime` and is not edited here (`AGENTS.md`).

## 2. Where it lives and what a person sees

**Decision: one visible "Draw" entry in the composer's plus menu, and the same entry in the Explore list. No slash command, and no model that decides on its own to draw.**

- Plus menu: `registry.register("plus", { id: "draw", label: "Draw a picture", desc: ..., icon: "image", order: 45, open: () => app.openDraw() , visible/disabled })` beside the existing entries in `chat/shell/shell.mjs` (lines 291 to 305: `files` 10, `library` 20, `project` 30, `instructions` 40, `voice-note` 50). The entry is always listed. When no image model is downloaded it still opens the Draw panel, which then shows the model row in the same states as every model (section 8) and one plain button to get it. It never starts a download by itself.
- Explore: an `explore` entry with the same action, so a person who does not use the plus menu finds it. It is not pinned by default (`pinnedByDefault` is not set).
- Why not a slash command: slash commands here are Roberta's (`send:intercept`, `chat/roberta/`) and answer without the model; a hidden text command would be a second way to cause a multi-gigabyte load. Why not "a reply that carries a picture": the chat model is text-only (`documents-ui.mjs` line 39 even refuses pictures in local mode), so a reply cannot decide to draw. Both can be added later without changing the data in section 4 because they would call the same `plcApp.draw(...)`.
- The Draw panel is a modal built with `window.plcDialogs.open` (title, content, actions: `chat/dialogs.mjs`), not a new layout (`AGENTS.md`: the shell is the one layout; no native `confirm`/`alert`/`prompt`). It holds: the prompt box, "Draw" and "Stop" buttons, the progress line, the model row, a short "Where this is made" statement (section 12), and an "Options" disclosure (section 3).
- A drawing is a message in the open chat: the person's prompt becomes a user message (text, as typed) and the picture appears as the answer, so the thread reads as it did. A person can draw from a temporary chat; its bytes are then kept in memory only (section 5).

## 3. What a person controls

| Control | First version | Why |
| --- | --- | --- |
| Prompt | yes, required, 1000 characters, counted on screen | adapter bound |
| Negative prompt | under Options, optional | adapter field `negative` |
| Steps | under Options, 1 to 50, default 8 | adapter bound and default; the person is told "more steps take longer" with no number promised (**unverified**: no timing is claimed here) |
| Seed | shown after drawing (it is in the picture's record), settable under Options, "Random" is the default and picks a new integer | repeatability; the app itself must not hide it |
| Guidance | under Options, 0 to 20, default 7.5 | adapter bound |
| Size | not offered | the adapter has no size field (section 1) |
| `vaeTileSize` | not offered; a card may set 32 on a device whose advisory says memory is tight, and records it | adapter field; a device choice, not a taste |
| Stop | yes, a real `AbortSignal` abort, focus moves to it when drawing starts, and nothing half-made is kept | `invoke` aborts through `signal`; `unload()` aborts too |
| Number of pictures | one at a time | the adapter refuses a second invocation (`already has an active invocation`) |

The first progress text is "Preparing the model" (reading and joining the files) then "Step N of M" from the `progress` events. A stage list is available when the adapter is run staged (`stagedSessions`), but whether the product should use staged loading is a memory question for T1595, not a screen.

## 4. How a picture lives in the thread

**A new field on a message, `pictures`, a list of picture records; the bytes are not in the message.** `chat/threads.mjs` keeps a message small (it lists `attachments` as names and ids and keeps unknown fields up to 40 fields and 20 KB per message through `keepUnknown`; `MESSAGE_FIELDS` is the set it handles itself). A record:

```
{ id, kind: "drawn", docId, sha256, mime: "image/png", bytes, width, height,
  prompt, negative, steps, seed, guidance, sampler, vaeTileSize,
  model: { id, revision },       // for example Tiny SD and the pinned CDN revision, as the manifest names them
  madeOn: "this device",         // or the outside service, section 11
  madeAt, ms }
```

- `prompt` and the other settings are a small record, well inside the 20 KB message budget (the prompt is at most 1000 characters, the negative the same).
- The message `content` also holds one plain sentence ("Drew a picture: <the prompt>"), so a build that does not know `pictures` (it keeps the field untouched through `keepUnknown`) and every text export still show what happened. This is the "never silently dropped" rule of `docs/FILE-COMPATIBILITY.md` rule 3 applied to this field.
- `chat/threads.mjs`: add `pictures` to `MESSAGE_FIELDS`, normalise it (at most 8 records a message, strings cut to the adapter bounds, ids checked), and do not feed it to the model: `contextMessages` and `conversation-messages.mjs` must not send the prompt's picture to a chat model (the text sentence is enough). `threadToMarkdown` writes the sentence and the prompt, no image.
- The status field already has the states needed (`STATUS.STREAMING`, `STOPPED`, `FAILED`, `INTERRUPTED` in `chat/threads.mjs`). A drawing stopped by the person is `stopped` and keeps no bytes; a page killed mid-draw is `interrupted`, as the vault plan already does for replies (`docs/ENCRYPTION-AT-REST-PLAN.md` step 2.2).
- A drawing is not started again unasked after one that did not finish (the shared rule of model-runtime's `load-marker.mjs`, T1664): `chat/models/services.mjs` keeps a marker file, `plc-drawing-state/unfinished-drawing.txt` in the image model's OPFS folder (a device store, no new storage key), under the Web Lock `plc-image-unfinished-drawing`, from just before a drawing until it ends in the page. One found when the next drawing starts (the page was closed, reloaded or stopped by the browser) makes `draw()` in `chat/pictures/pictures.mjs` ask first ("The last picture did not finish", Try again or Cancel); Cancel draws nothing and leaves the marker, so the question comes again. Browsers without Web Locks keep no marker.
- Show: the picture in the message with the sentence "Drawn on this device by Tiny SD (<revision>) from your prompt" and a small details list (prompt, steps, seed, guidance, sampler, time). Buttons: Save to device (a download of the PNG), Draw again with the same prompt (new seed), Reuse the settings, Delete the picture.
- Alt text is the prompt, stated as the prompt: `alt="Picture drawn from the prompt: <prompt>"`. It is never written as a description of what the picture shows, because the app does not know that (**the model's output is not checked by the app**).

## 5. Where the bytes are kept

**Decision: in the document database, as a document of kind `picture`, not in OPFS.** Reasons, all from the code and the vault plan:

- `chat/documents/doc-store.mjs` already keeps attached pictures (`kind: "image"` with `dataUrl`, written in `chat/documents/documents-ui.mjs` line 43). With the vault on, documents live in the vault, each sealed with its own key, so deleting one destroys its key (`docs/ENCRYPTION-AT-REST-PLAN.md`, "Per-chat keys" and the `doc.put` / `doc.del` events). OPFS holds model weights, which the plan states are not encrypted by design (the plan's "Not encrypted (by design)" list), so a picture there would be plain text on disk with the vault on. That is the deciding fact.
- A temporary chat's documents are memory only (`doc.temporary`), which gives "nothing is kept" for free.
- Record: `{ id, name: "Picture", kind: "picture", size, addedAt, sha256, mime, width, height, bytes, temporary }`. `meta()` in `doc-store.mjs` lists it without its bytes. The `sha256` is checked when the bytes are read back, and is the same hash the message record carries, so a picture that was altered or damaged is shown as "this picture could not be read" and not drawn.
- Bytes as a `Blob`/`ArrayBuffer`, not a data URL, unless the vault's document backend cannot hold binary. **Unverified**: whether `app.docsBackend` (`chat/vault/`) serialises binary values; the existing images are strings. T1596 settles this first by a test; if not, base64 is stored and the size note below counts the extra third.
- Size: no PNG size is claimed here (**unverified**; T1596 records the size of real 512 by 512 outputs). The existing `LIMITS` in `chat/documents/documents.mjs` have `imageBytes` for attached pictures; drawn pictures need their own limit, `pictureBytes` per picture, and a per-chat count (proposal: 40 pictures in a chat; owner may change it, Q5). When the limit is reached the Draw button says so and offers "Delete a picture" and "Save to device first"; it never deletes silently.
- Thumbnails: not stored. The thread draws the stored picture scaled by CSS; a separate thumbnail would be a second copy of person data to seal and delete. Revisit only if a measured list view is slow (**unverified**).
- Storage budget: the Storage screen (`chat/storage/storage-ui.mjs`, the "Attachments" row at line 45) gets a "Pictures you drew" row with its size and "Delete all pictures"; Settings > Models > Memory and storage lists only the **model files** (OPFS), not the pictures, so the person is not told one number that mixes weights with their own work.

## 6. Deleting a picture and a chat

- Deleting a picture removes its record from the message and `docStore.remove(docId)`. With the vault on that is `doc.del`, which destroys the per-document key (crypto-shredding, `docs/ENCRYPTION-AT-REST-PLAN.md`), and the compaction scheduler then rewrites the log so the sealed key record goes too (`docs/VAULT-COMPACTION-ON-DELETE.md`).
- **Finding:** today a deleted chat's documents are removed only by `pruneOrphanDocs()`, which `index.html` calls at start (line 1333) and the Storage screen calls on "Delete unused"; `referencedDocIds()` in `chat/documents/documents-ui.mjs` reads only `m.attachments[].id`. So bytes of a deleted chat can stay until the next start. For pictures this is not enough, because the requirement is that deleting a chat removes its picture bytes cryptographically. The card T1596 must remove a chat's picture documents in the same step that removes the chat (permanent delete and the 30-day purge `purgeExpired`, `TRASH_DAYS` in `chat/threads.mjs`), and keep prune as the backstop. **Unverified**: which exact function in `chat/core/thread-state.mjs` performs the permanent delete; T1596 finds it and adds the call there.
- **Hazard that sets the release order:** an older build's prune would delete a picture document, because it does not know the `pictures` field and so does not count it as referenced (`referencedDocIds`). Stepping back one release must not lose pictures. This is the two-release rule of `docs/DATA-COMPATIBILITY.md`: release N changes `referencedDocIds` to also count `m.pictures[].docId` (and the storage screen's "unused" count), and ships without writing pictures; release N+1 writes them. T1596 is therefore two releases, and the data snapshot is taken from N+1.

## 7. Export and import

Facts: the chat history file is `plc-history/1` (`{format, exportedAt, app, threads}`) and carries threads only; attachments appear as names and are reported missing on import (`chat/history/history-io.mjs` line 100). Documents travel in the protected backup (`plc-backup/2`, `FILE_FORMATS` in `chat/transfer/file-formats.mjs`).

Proposal (owner decides, Q1):

1. **The history file stays `plc-history/1`.** Messages carry the `pictures` records (prompt, settings, model, hash) but not bytes, plus the plain sentence in `content`. An older build reads the file, keeps the field (`keepUnknown`), shows the sentence, and loses nothing it could show. On import a record with no bytes shows "Picture not included in this file. Prompt: ..." with a "Draw again" button. This needs no new format number and no refusal by older builds, which is why it is the recommendation.
2. **The protected backup carries the picture bytes**, in the existing documents section (`docs`, each with `kind: "picture"`), so a full backup restores the pictures. `plc-backup/2` is already current; adding documents of a new `kind` inside the section is read by an older build as documents it ignores or lists (**unverified**: T1596 tests an older reader on the real fixtures in `tests/fixtures/files/`). If that test shows an older reader would drop them, a `plc-backup/3` is needed (a format change: number added to `FILE_FORMATS`, the reader for `/2` kept, a snapshot by `node scripts/file-snapshot.mjs capture`, per `docs/FILE-COMPATIBILITY.md` "Changing a file format").
3. An optional second choice in Transfer chats: "Include my pictures" writing `plc-history/2` with a `pictures` list beside `threads` (bytes as base64). Not recommended for the first release: a newer-format file is refused whole by every older build, which is the right rule but a poor surprise for a person sharing a chat file, and the file grows by the pictures.
4. Import never overwrites (rule 5 of `docs/FILE-COMPATIBILITY.md`): imported pictures get new document ids if an id exists, the `sha256` is checked on the way in, and an import into chats held read-only for a newer version is refused with the existing reason (rule 4).
5. Pictures are never part of a share link or QR (`chat/transfer/`), and `docs/DATA-HANDLING.md` gets a new "Pictures you draw" section stating what is kept, where, and that nothing leaves the device on the local path (`npm run data-handling:check` reads the document against the code).

## 8. The image model in Settings > Models and the states

Follow `docs/MODEL-UI-PLAN.md`: the states none, downloading, downloaded, loading, loaded, failed; "in use" is separate from "loaded"; a click on a model in a picker toggles whether it is loaded; the system voice and providers are not models.

- Settings > Models > **Other models** (`chat/shell/models-page.mjs`, section 4 "Other models", `otherCard`) gets a row "Tiny SD (image)" drawn with `chat/shell/model-row.mjs` (`rowParts`, `renderRowText`), from a new `kind: "image"` view-model in `chat/models/models-view.mjs` (`vm` builders there already do `language`, `voice`, `provider`, `system`; residents come through the memory list at line 99). Actions: Download (states the size first, as the shared preparer does), Load, Unload, Remove (says how much storage it frees). One model only in the first version.
- The same row appears in the Draw panel, not a second implementation.
- Words that must be written and cleared with Brand (advisory input only, not approval): the phone advisory ("On a phone this may be slow, or may not work", already the board's wording from ui_team), the memory note (section 9) and the OpenRAIL-M notice beside the weights (John's decision of 2026-11-30, T911).

## 9. The memory policy (one model at a time)

`runtime/memory-manager.mjs`: a resident is `{id, kind, label, state(), isBusy(), unload(), estimateBytes?()}`, registered in `chat/models/services.mjs` (`chat-llm`, `matching`, `voice` are the examples at lines 28, 48 and 75), and a model calls `acquire(id)` before it works and releases the lease after. The manager never loads anything.

- Register `{ id: "image", kind: "image", label: "the image model", state, isBusy, estimateBytes, unload }`. `estimateBytes` returns the manifest peak, so the offer in `chat/models/memory-offer.mjs` can state a plain size note. The only measured peak is near 10 GB on one Mac (`IMAGE_PEAK_NOTE`); **it is shown as "measured on one computer", never as a promise for the person's device**.
- "One model at a time" **on** (`plc.modelMemory.v1`): drawing first asks `acquire("image")`, which unloads the chat model and the voice and waits for a busy one; sending a chat message afterwards does the reverse. The person sees "Making room: unloading <model> to draw" before it happens. **Off**: the app tries what was asked and says what happened; a failed load is offered the switch and never switched for the person (the standing rule of `docs/MODEL-MEMORY-PLAN.md`). There is no predictive mode.
- Stop unloads: a drawing that is stopped or fails leaves no loaded model behind (card T1595 test: never leave a model loaded after Stop). A finished drawing keeps the model loaded only when the policy is "keep"; under one-at-a-time it stays loaded until another model needs the room (the same as the chat model). **Unverified**: whether keeping it loaded is wise at a 10 GB peak; T1595 decides after a measurement and the owner may prefer "unload after each picture" (Q4).
- `staged` loading in the adapter (`stagedSessions`) reads one graph at a time and may lower the peak. **Unverified** by any measurement in this repo; T1595/T1598 measure before the note claims it.

## 10. A device that cannot run it

Same states and plain words as every model; nothing is hidden and nothing is a gate except what the verdict says:

- No WebGPU (`deviceVerdict` returns `ok: false`, `no-webgpu`): the row shows "Not available in this browser" (the string already in `UNSUPPORTED_BY_KIND.image`, "On-device images are not available in this browser."), the Draw entry stays listed and opens the panel with that sentence, and Download and Load are disabled. No outside service is offered silently (section 11).
- Phone, small graphics buffer, little or unknown memory, software adapter: the row is usable and shows the advisory in plain words before download and before load. A desktop is never refused by a number (`device-policy.mjs` header). iPhone/iPad: advisory only; "a phone default is NOT promised" (board T1595 text), and the iPhone result is what T1598 records, not what this note guesses.
- Offline: a downloaded model draws with the network off (to be proved by T1598); with no model downloaded the panel says "Download the model while online" (`chat/connection/connection.mjs` gives the sentence for a refusal, `connection:changed`).
- Failed: a failed download or load shows `failed` with Repair and Remove as every model does; a damaged file is refused (`cache-corrupt`) and offered repair (`image-tiny-sd.mjs` `corrupt()`).

## 11. The outside-service option, kept separate

Local mode must never silently fall back to an API, and an API mode must not silently use the device (`AGENTS.md`). So:

- The outside image service is a separate choice in Settings under **Connected provider** (card T1597): an OpenAI-compatible image endpoint with the same rules as the chat provider (`chat/provider/`): the key lives in the vault, never in a descriptor or export; the page states before the first send what leaves the device (the prompt and the picture's size); the endpoint's identity is shown.
- It is not a mode of the same Draw button. The Draw panel shows one "Draw with" choice that is explicit and remembered (`on this device` or `<endpoint name>`), and the person's choice never changes by itself on a failure. A failure says what happened and offers the other route as a button, not as an automatic retry.
- A picture made by the service records `madeOn: "<endpoint host>"` and the model name the service reported, so the honesty line (section 12) stays true. The network inventory (`npm run inventory:check`, `scripts/network-inventory.mjs`) lists a new host only when the person has configured it.
- It reuses the provider engine's image adapter that Cosmogenitor integrated (T521) through the shared `model-runtime` if available; PLC does not duplicate it. If that adapter is not in the vendored copy, the change is made in `/cosmoshot/model-runtime` and re-pinned (`AGENTS.md`), not here.

## 12. The honesty line

Shown in the Draw panel and in every picture's details, from the record, not from fixed text:

- On this device: "Drawn on this device by <model> (<revision>) from your prompt. Your prompt and picture were not sent anywhere."
- Outside service: "Drawn by <endpoint host> using <model the service named>. Your prompt and the picture size were sent there."
- The model's licence notice (OpenRAIL-M) sits beside the weights in the model row and in the details, with a link through `chat/site/site-links.mjs` only (`siteLinks().href(page, anchor)`; the app never names `/help/` itself).
- A plain note that the app does not check what the picture shows or the prompt's effect; the prompt is the only description it has.
- Nothing about the prompt or the picture goes into diagnostics (`AGENTS.md`: diagnostics must not capture prompts or replies), and `docs/DATA-HANDLING.md` and its test are updated in the same change.

## 13. Accessibility

- Alt text: "Picture drawn from the prompt: <prompt>" (section 4).
- Focus: opening Draw focuses the prompt; starting a drawing moves focus to Stop; when the picture arrives focus returns to the message, and the progress and completion are announced through a `role="status"` region (the pattern used by the library note in `documents-ui.mjs`).
- Reduced motion: no animated progress under `prefers-reduced-motion`; a text line "Step 3 of 8" is the progress.
- Touch targets and contrast follow the open phone cards (T1687, T1599) and `tests/e2e/a11y-touch.e2e.mjs`; the Draw controls are added to that suite.
- Stop is a real button reachable by keyboard; Escape closes the panel only when nothing is running, otherwise it asks through `plcDialogs.confirm` whether to stop.

## 14. Decisions that need the owner

**Answered 2026-12-15 (board T2814, on the owner's standing authorization; each answer follows a rule the programme already has).** 1: the plan's recommendation (history file `plc-history/1` carries the record, not the bytes; the protected backup carries the bytes; no `plc-history/2`). 2: the document store, sealed by the vault. 3: yes, release N writes nothing. 4: the same as every model: the person's "One model at a time" switch is the only policy; Stop or a failure leaves nothing loaded; T1598 may reopen it after a real device measurement. 5: 40 pictures per chat, 2 MiB per picture (`PICTURE_LIMITS` in `chat/pictures/pictures-model.mjs`), "Delete all pictures" asks first with `danger`, nothing is deleted silently at a limit. 6: plus menu and Explore only; no slash command in the first version. 7: explicit and remembered, never switched by itself. 8: Brand's advisory notes (mail of 2026-12-15, recorded on T1596) are taken as given: the phone advisory stays; the memory note is "Drawing needs a lot of memory. On one computer it peaked near 10 GB. Your device may need more or less."; "Making room: unloading <model> to draw. You can chat again after it draws."; the licence line is "Shared under the OpenRAIL-M licence, which limits some uses. Read the licence." (never "open source" or "free to use"); one unsupported sentence, "On-device images are not available in this browser.", and no "WebGPU" in visible text; "Download the model while you are online"; the honesty line has no raw revision ("Drawn on this device by Tiny SD from your prompt. Your prompt and picture were not sent anywhere."; the revision is in the details); "The app does not look at the picture. Your prompt is the only description it has."; person-facing words are "draw" and "picture", not "generate", "render" or "image", except the settings row "Tiny SD (image)". Bytes are kept as a PNG data URL string (like attached pictures), so the vault, the backup JSON and the document store need no binary path (section 5's open question).

The questions as they were asked:

1. **Do pictures go into exported chat files?** Recommendation: history file `plc-history/1` carries the record (prompt, settings, model, hash), not the bytes; the protected backup carries the bytes (section 7). Alternative: `plc-history/2` with bytes (older builds then refuse it whole).
2. **Where bytes live.** Recommendation: document store, sealed by the vault (section 5). Alternative OPFS is not recommended: plain on disk with the vault on.
3. **Release order.** Release N teaches prune and the storage screen about `pictures` and writes nothing; release N+1 writes pictures (section 6). Agree to ship the first release without a visible feature?
4. **Keep the image model loaded after a picture, or unload each time?** Undecided until T1595 has a measurement on a real device.
5. **Limits:** a count per chat (proposal 40), a maximum size per picture, and whether "Delete all pictures" asks first. No numbers here are measurements.
6. **Entry point:** plus menu and Explore only (this note), or also a slash command later?
7. **Default Draw route when both a local model and an outside service exist:** this note says the person chooses explicitly and the choice is kept; there is no default that switches by itself.
8. **Brand and UI advice** is invited on the words in sections 8, 10 and 12 (advisory input; approval is a separate dependency, not part of this note).

## 15. Data-format consequences

| Change | Kind | Rule |
| --- | --- | --- |
| New message field `pictures` | an addition to a record that `keepUnknown` already preserves | `docs/FILE-COMPATIBILITY.md` rule 3; no key renamed; `plc.formats.v1` not raised by itself. Two releases because of the prune hazard (section 6) |
| Documents of `kind: "picture"` in `plc-docs` and the vault | a new value inside an existing store | `DB_FORMAT` (1) is unchanged because the schema is unchanged; the vault's `doc.put` is unchanged; an older reader may list or prune them (section 6) |
| New storage keys, if any (for example the remembered "Draw with" choice, last-used settings) | a new key | each is classified in `chat/vault/key-classes.mjs` and `docs/evidence/encryption/storage-inventory.json`, owned by one file, written only through `appLocal` (`tests/storage-inventory.test.mjs`); a `format` and `since` are recorded |
| History file | unchanged `plc-history/1` | section 7 |
| Protected backup | `plc-backup/2` with picture documents, or `/3` if an older reader would drop them | section 7; a format change needs a snapshot from a build that writes it |
| Data snapshot | one new snapshot from the N+1 build that writes pictures | `node scripts/data-snapshot.mjs capture` (the capture script needs a picture in its scripted session: a fixture engine, not Tiny SD) and `node tests/e2e/data-upgrade.e2e.mjs` |
| File snapshot | one new snapshot if the backup changes | `node scripts/file-snapshot.mjs capture` |

## 16. Qualification plan (what T1598 proves, and what it does not)

- A real generation from a downloaded model with the network cut (as the T726 nano check did for chat), reload, and the picture still there.
- Every earlier data snapshot loads in the build that writes pictures; the new snapshot loads in the current build (`tests/e2e/data-upgrade.e2e.mjs`).
- File compatibility: an exported chat with a picture imports; an older build reads or refuses it whole with one message (`tests/e2e/file-import.e2e.mjs`).
- The vault: turn on, draw, turn off, turn on, pictures intact; delete a chat and its picture bytes are unreadable (crypto-shredding test, and a log scan after compaction).
- The memory switch: chat model then image model, both orders, busy refusal, failed load offered the switch.
- Real Safari on the Mac with real keystrokes, offline and reload (T720/T729 style), and the iPhone 15 Pro as advisory: record what happens at the read 1 GiB buffer limit; do not promise.
- Accessibility: alt text, focus on Stop, reduced motion.
- Every timing figure carries a quiet-host load note. The report lists what is not shown (anyone looking at the pictures, quality of output, other devices).
- CI uses a fixture engine, not Tiny SD; one real Tiny SD run on a desktop is retained as evidence (T1596).
- Done 2026-12-16 (T3065): the first real Tiny SD drawing, on live privatelocal.chat (92eccb8) in Chrome 159 on an Apple M-series MacBook (18 GB): download 135 s, Step 1 at 20.8 s,
  picture at 31.3 s, peak Chrome memory 4.1 GB in total. Its picture showed a seam where the four 256 px VAE tiles met (each tile is normalised by its own statistics and was cropped
  hard); model-runtime 1.17.1 blends the overlap instead. That Mac's managed Chrome makes site data session-only, which caps a site at about 300 MB: the run used a disposable Chrome
  with `--unlimited-storage`. Evidence: `/cosmoshot/store/privatelocalchat/qualification/t3065-mac-chrome-drawing-20261216/`.

## 17. Step plan: what each later card builds

Order: T1594, then T1595, then T1596, then T1597 and T1598 (T1597 and T1598 depend on T1596; T1598 also on T1595). Every card ends with `npm test`, the area's e2e, and a ticked and dated line here.

**T1594, image model in Settings > Models** (wave 2). Built 2026-12-15 (commit `feat(models): choose, download and remove an on-device image model`). As built: `chat/models/image-manifest.mjs` (the pinned Tiny SD set: model-runtime 1.14.1, which PLC vendors, ships no manifest file, so PLC keeps the pins and `tests/image-manifest.test.mjs` compares them with `/cosmoshot/model-runtime/manifests/image/` when present), `chat/models/image-files.mjs` (OPFS streaming store and model-source reader; not the plan's single `image-model.mjs`), `chat/models/image-model.mjs` (controller over `createFileSetHost` and `createDownloadRecovery`), `imageRows` in `models-view.mjs`, the row and notes in `models-page.mjs`, a row in the Storage screen, `services.mjs` `loadImageModel`, two keys (`plc.imageDownloadIntent.v1`, `plc.test.image`). Not done on purpose: no Load or Unload (T1595), no worker or `registerTinySd` (T1595/T1596), no `local-models.js` change (the image model has its own controller; `window.localModels.image` was not added), no `app-config.json` or `catalog-data.mjs` change (the set is addressed from the configured model source plus the pinned folder, so `model-urls-baseline.json` and `network-origins.json` are unchanged), no service-worker change (the saved copy never contains the model). The ONNX Runtime files the engine needs (`ort/*`) are not in the set and not shipped by the app yet: T1595/T1596 must bring them. Tests: `tests/image-*.test.mjs`, `tests/e2e/image-model.e2e.mjs` (fake files, a real browser's OPFS). Not proven: a real 1.1 GB download from the CDN, a real graphics card, Safari.
- New: `chat/models/image-model.mjs` (a controller like `chat/voice/voice-engine.mjs`: wires the file-set installer to an OPFS store and the CDN source from `app-config.json`; actions download, load, unload, remove, repair; the adapter registered through `registerTinySd` in a worker or the model host).
- Edit: `chat/models/models-view.mjs` (an `image` view-model, `TIER_NOTES` words), `chat/shell/models-page.mjs` (the Other models row, Memory and storage), `chat/shell/model-row.mjs` (only if a new part is needed), `local-models.js` (expose `localModels.image` and its `view`), `chat/storage/storage-ui.mjs` (file list), `runtime/offline-readiness.mjs` and `scripts/service-worker.js` (the saved copy must not require the model; `tests/offline-precache.test.mjs`), `app-config.json` and `runtime/providers/catalog-data.mjs` only through `docs/CDN-POPULATION.md`'s recipe and the vendor rule, `docs/evidence/split/model-urls-baseline.json` and `docs/evidence/split/network-origins.json` (the new addresses; `npm run inventory:check`), `chat/vault/key-classes.mjs` and `docs/evidence/encryption/storage-inventory.json` for any new key, `docs/ARCHITECTURE.md` (the new file in `chat/models/`), `docs/MODEL-UI-PLAN.md` (one dated line).
- Tests: `tests/image-models-view.test.mjs`, a browser suite `tests/e2e/image-model.e2e.mjs` (download, offline reopen, remove with the freed size, a damaged file refused, visible controls only); no drawing yet.

**T1595, memory manager resident** (wave 3)
- Edit: `chat/models/services.mjs` (register `image` beside `chat-llm`, `matching`, `voice`), `chat/models/memory-offer.mjs` (the size note and the offer for a failed image load), `runtime/memory-manager.mjs` only if `kind: "image"` needs a label rule (it is generic today: **unverified**, read before editing), `chat/models/models-view.mjs` (the resident row), `docs/MODEL-MEMORY-PLAN.md` (one dated line).
- Tests: extend `tests/memory-manager.test.mjs` with a fake image resident (both orders, busy refusal, failed offer, Stop leaves nothing loaded); `tests/e2e/model-toggle.e2e.mjs` or a new `tests/e2e/image-memory.e2e.mjs` for the switch with a real chat model when the host allows.

**T1596, a drawn picture in the thread** (wave 4; two releases, section 6)
- Release N built 2026-12-15 (commit `feat(pictures): read and keep picture records before any are written`): `chat/pictures/pictures-model.mjs` (the record, `PICTURE_LIMITS`, `referencedDocIdsOf`), `chat/threads.mjs` (`pictures` in `MESSAGE_FIELDS`), `chat/transfer/portable-threads.mjs` (the rich backup keeps the records), `chat/documents/documents-ui.mjs` (prune and the storage screen count picture documents), `chat/documents/doc-store.mjs` (a picture's size counts), `chat/transfer/backups.mjs` (a backup's picture documents are restored as they are, PNG only, bounded), `chat/history/history-io.mjs` (a picture outside the backup is named in the import preview), `chat/storage/storage-ui.mjs` (a "Pictures you drew" row when there are any). Writes nothing. Test: `tests/pictures-model.test.mjs`.
- Release N in production 2026-12-16 (`f088a36`, verify-release passed).
- Real MacBook (M3 Pro), 2026-12-16: Safari 27 refused the download ("a chunk exceeds the 8388608 byte limit": it hands a fetch body over in views of a larger buffer); the model source (`chat/models/image-files.mjs`, `boundedChunks`) now passes it on in 1 MiB pieces that own their bytes, which also covers the voice and embedding sets. A disposable headless Chrome 159 profile could not keep more than about 300 MB in private storage at all (a fresh origin failed the same way), so that run was dropped for Safari. With the fix Safari downloaded and checked the 1.09 GB in about 3 minutes, but the drawing ended the tab's web process both times it was tried, once while the model was prepared and once at step 1 (the process near 4 GB, no crash report): drawing in Safari on a Mac is not yet shown to work. Until it is, Tiny SD is not offered in Safari or any browser on its engine, nor on an adapter without 16-bit shaders, which the engine refuses (`canRun` in `chat/models/image-model.mjs`: the Draw panel says "Drawing does not work in Safari yet…" or "On-device images are not available in this browser.", the Settings row "Not available in this browser"). A drawing the page does not live to finish is now saved as begun, and after the next start it says "The drawing did not finish… Nothing was kept." instead of leaving the prompt unanswered.
- Release N+1 built 2026-12-16 (commit `feat(pictures): draw a picture on this device, in the chat`): `chat/pictures/pictures.mjs` (Draw panel that follows the download, progress and a real Stop on the bubble, the picture with its honesty line and details, Save to device, Draw again, Reuse the settings, Delete; "Delete all pictures" in Storage; Regenerate, Continue and Edit are not offered on a drawing, so the chat model never answers in its place), `picture-engine.mjs` / `picture-worker.mjs` / `picture-runtime.mjs` (the engine in a worker; ONNX Runtime 1.31.1 WebGPU vendored in `chat/vendor/onnxruntime-web/1.31.1/` with `PROVENANCE.json`, the .wasm in two parts under the host's 25 MiB limit, every file checked against its pin and run from the checked bytes; left out of the saved copy until first fetched), `chat/models/services.mjs` (the resident's engine loader; a fixture engine through the development test hook), `chat/list/conversation-list.mjs` and `chat/history/history-io.mjs` (a permanent delete and Delete all chat history erase the pictures), `chat/models/image-resident.mjs` (Brand's memory sentence). Tests: `tests/picture-runtime.test.mjs`, `tests/pictures-model.test.mjs`, `tests/e2e/drawn-pictures.e2e.mjs` (fixture engine, visible controls only). Not shown by these: a real Tiny SD drawing on a graphics card (the device run is recorded below when it is made).
- Release N (reads, writes nothing): `chat/threads.mjs` (`pictures` in `MESSAGE_FIELDS`, normaliser), `chat/documents/documents-ui.mjs` (`referencedDocIds` counts `pictures[].docId`), `chat/storage/storage-ui.mjs` (the "unused" count and the Pictures row), `chat/transfer/portable-threads.mjs` and `chat/history/history-io.mjs` (the missing-bytes note on import).
- Release N+1 (writes): new `chat/pictures/pictures.mjs` (the feature: `createPictures({...})`, the Draw panel, the record, save to doc store, delete), `chat/pictures/pictures-model.mjs` (pure: records, limits, alt text, the honesty sentence; unit-tested), `chat/pictures/pictures.css` if needed; edit `chat/shell/shell.mjs` (the `plus` and `explore` entries), `index.html` (create the feature and add `plcApp.openDraw`/`plcApp.draw`; no `await` between registering the page's listeners and creating the thread state, `AGENTS.md`), `chat/core/messages-view.mjs` (render a picture with its details through `messageDecorators`), `chat/core/sender.mjs` or `thread-state.mjs` (delete a chat's pictures with the chat), `chat/documents/documents.mjs` (the `pictureBytes` limit), `chat/documents/doc-store.mjs` (`meta()` for the picture kind), `chat/transfer/backups.mjs` and `chat/transfer/portable-backup.mjs` (bytes in the protected backup), `chat/events.mjs` only if a new event is truly needed (then `docs/ARCHITECTURE.md`'s table, enforced by `tests/architecture-doc.test.mjs`), `docs/DATA-HANDLING.md`, `docs/DATA-COMPATIBILITY.md`, `docs/FILE-COMPATIBILITY.md`, `docs/ARCHITECTURE.md` (the `chat/pictures/` folder row), `docs/RESTRUCTURE-PLAN.md` if the page shrinks.
- Evidence: a data snapshot (`tests/fixtures/data/`) and, if the backup changes, a file snapshot (`tests/fixtures/files/`); `tests/e2e/pictures.e2e.mjs` with a fixture engine; one retained real Tiny SD run on a desktop under `docs/evidence/`.

**T1597, the outside image service** (wave 5)
- Edit: `chat/provider/provider-settings.mjs` (a section under Connected provider), `chat/provider/api-formats.mjs` (or the shared `model-runtime` adapter, not a copy here), `chat/pictures/pictures.mjs` (the explicit "Draw with" choice, the record `madeOn`), `chat/shell/models-page.mjs`, `docs/evidence/split/network-origins.json` and `npm run inventory:check`, `docs/DATA-HANDLING.md` (what leaves the device).
- Tests: missing key, wrong endpoint, differing origin, a failed generation leaves nothing half-saved, no fallback in either direction (mutation checks).

**T1598, qualification** (wave 5)
- No feature code. Adds `tests/e2e/pictures-offline.e2e.mjs` if the offline run is scripted, evidence files under `docs/evidence/images/`, and the dated lines in this note, `docs/OFFLINE-PLAN.md` and `docs/HANDOVER.md`. Lists what is not shown.

## 18. Standing rules this plan keeps

Local mode never silently falls back to an outside provider; nothing a person writes or draws leaves the device on the local path; every storage key is classified and goes through `appLocal`/`appSession`; a format change ships in two releases with a snapshot from a build that writes it; no native `confirm`/`alert`/`prompt` (`window.plcDialogs`); a download states its size first; weights from the CDN carry the OpenRAIL-M notice beside them; production contains no diagnostics UI for pictures (anything of that kind stays inside the `DEV_DIAGNOSTICS` markers or `dev-tools/`); `runtime/providers/` and `vendor/` are not edited here.
