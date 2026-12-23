# Data compatibility

Everything a person keeps in Private Local Chat lives in their browser, per address: chats, projects, memory, presets, drafts, settings, documents and the optional encrypted vault. This is how that data stays intact when the app changes, on privatelocal.chat, where browsers fetch new builds without asking, and in a copy someone hosts and upgrades themselves.

## Where the formats are

- **`chat/vault/key-classes.mjs`** gives every storage key a `format`: the highest format of that key's value this version reads and writes. A key named `...vN` has format N. This table is the code twin of the inventory.
- **`docs/evidence/encryption/storage-inventory.json`** lists every key and database with its class, owner, `format` and `since` (the first release that used it). `tests/storage-inventory.test.mjs` fails if the table, the inventory and the source disagree.
- **`plc.formats.v1`** is a small plain record in each browser: the highest format of each store that any version has used there. A starting version brings it up to date and never lowers it.
- **`plc-docs`** (the document database) carries its IndexedDB version as `DB_FORMAT` in `chat/documents/doc-store.mjs`, and **`plc-vault`** carries `VAULT_FORMAT` in `chat/vault/vault.mjs`.

## Changing a stored format

1. **Two releases.** Release N reads both the old and the new format, writes the new one, and keeps the old one readable. Release N+1 may stop writing the old format, and the old format stays readable for at least a stated number of releases. Because of this, stepping back one release always works.
2. **A store may move to a new key name** (`plc.memory.v1` to `plc.memory.v2`) instead of changing in place. The older keys of that family then count as superseded for any version that does not know the new name.
3. **A migration** writes the new form beside the old one, reads it back to confirm it, and only then switches. It is safe to interrupt and safe to run again. It never deletes the previous form until the new one has been read back and used successfully.
4. **Raise the number** in `key-classes.mjs` and the inventory (and `DB_FORMAT` or `VAULT_FORMAT` where those change), add the migration and its tests, and capture a snapshot from a build that writes the new format (below).

## Newer data is left alone

When a browser holds data from a newer version than the one running, that version:
- reads it as before,
- never writes to it or removes it (`createAppStorage` refuses writes, removals and `clear` for those keys, and the vault copy is read-only too),
- says so once, in plain words, with the option to reload for the newest version, and points to Settings, Storage and backups for a copy,
- leaves every other store working normally.

It decides this from the record `plc.formats.v1` and from the keys present (a key named for a higher version of a known store). A document database created by a newer version raises a `VersionError`, which is handled the same way. `chat/vault/data-formats.mjs` holds the logic, `chat/vault/format-guard-ui.mjs` the message, and `tests/e2e/format-guard.e2e.mjs` proves it in a browser.

### A vault this version cannot fully read

The vault reader refuses rather than guesses. Opening with a known key checks the supplied header and the header stored at that moment, and refuses a format this version does not support. Start-up that cannot read the vault header at all (a `VersionError` or any read failure) stops with an error and keeps the vault marker, the header and the log, instead of carrying on as if there were no vault. Compaction refuses with an explicit error, before it replaces or deletes anything, when the log holds an event of a type this version does not know, so a newer version's records are never dropped; unknown fields inside a known event are still allowed. `tests/vault-reader-hardening.test.mjs` covers all three; its future-format constant is now `plc-vault/999`, because `plc-vault/2` is supported (below).

The header may carry the **semantic format `plc-vault/2`** once typed encounters are admitted (`docs/OWNED-CONVERSATION-STORE.md`). The encryption (AAD and wrap) domain stays `plc-vault/1` and the IndexedDB schema stays 1. A build that only knows `plc-vault/1` refuses a `plc-vault/2` header on both unlock paths. The encounter writer uses the typed commit for typed records, key generations and the internal index. Genuine semantic-2 snapshots from that writer exist: `011-v0.90.0-8662a36` and `012-v0.90.0-d822a68` (private builds, the vault locked, unlocked and reloaded; the vault header carries `plc-vault/2` and the chats have their own `c:` keys).

### Legacy recovery wrap and offer record (T1075, withdrawn 2026-12-06, no format number raised)

Dev and test builds briefly offered encryption to new profiles with a recovery code. That offer is withdrawn (encryption stays opt-in). Such a profile may hold a header wrap of `type: "recovery"` and the plain key `plc.encryptionOffer.v1`. Current builds still open it with its passphrase: they only look at `passphrase` and `passkey` wraps, never drop the unknown wrap when the header is rewritten (`tests/vault-recovery-legacy.test.mjs`), and keep the key classified as plain. No production profile has either.

## Optional sign-in evidence and image credentials (T1635, T1597)

Release A (`e908a67`, same app as `8dd90ed`) reads the two versioned entries in the inventory’s
`vaultInternalKeys` list. Release B adds the writers. Both use existing
encrypted key-value records. Neither changes the identity link format,
the database version or the encryption format. Earlier readers preserve
unknown entries on replay and compaction. Both entries stay outside the
browser storage mirrors, file exports, backups and sharing. Turning off
encryption discards them with the vault. Turning off Remember API keys
also removes the saved image provider.

`meta/identityCorrespondence.v1` holds a format number and a bounded
list of accepted statements, one per pair of existing link IDs. A receipt
requires fresh verification against the current links and cached issuer
documents. Removing a link invalidates its receipt at the link commit,
then removes the corresponding evidence under the same writer lock.
A crash between those writes leaves an orphan that cannot match a new
link ID. The next confirmation or unlink prunes it. The vault log keeps
historical records until compaction.

Capture with `node scripts/data-snapshot.mjs capture --correspondence-fixture`
on a clean private build. The fixture seeds two synthetic T32 links and
their discovery cache, then verifies and writes a signed T1634 pair using
the configured site build. The upgrade probe compares the complete saved
record before and after an unrelated write and reload. For rollback,
run the same probe and fixture against the release A app.

On 20 December 2026 the clean writer at `036252b` produced snapshot
`019-v0.114.0-036252b`. Both the plain and encrypted replays passed on
`036252b`, `8dd90ed` and the previous app `7be81bf`. The oldest build
lacks the reader accessor, so the test inspected the preserved vault entry
directly in the unlocked session. The replay changed only the test probe.

## Data from every release: the snapshot suite

`tests/fixtures/data/` holds one folder per snapshot, numbered from `001`, named `NNN-<release>-<commit>`. Each has:
- `meta.json`: the release, the commit, the app build, and the format of every key as the capturing build understood it,
- `plain.json` and `vault.json`: everything the browser held after the real release was used (local and session storage, and every IndexedDB database with its schema and records), plus what the app itself read back (`expected`). The vault snapshot is the same person with the encrypted vault on; its passphrase is in the file.

`tests/e2e/data-upgrade.e2e.mjs` restores each snapshot, oldest first, into a fresh browser, starts the build under test (unlocking the vault where there is one), and checks that:
- every chat, project, memory item, preset, draft, setting and document is there (new fields never matter; missing or changed content always does),
- no store was blocked as newer and no page error was reported,
- the content does not change by itself after start,
- the app can write (a memory item is added), restart, and still shows the old content and the new item.

Other tests keep the set honest (`tests/data-fixtures.test.mjs`): the folders are numbered without gaps, a vault snapshot holds nothing readable, no snapshot holds an API key, every format the code supports was written by some snapshot, and the newest snapshot is at most 15 releases behind the newest release (checked where git tags are present).

### Capturing a snapshot

```sh
node scripts/data-snapshot.mjs capture                                   # the checked-out commit (release from git describe)
node scripts/data-snapshot.mjs capture --release v0.57.0 --commit <full sha> --out tests/fixtures/data   # an extracted release tree, with no .git
```

The script uses the real app through its interface: two chats (one with an attached document), a project, a pinned chat, a memory item, a preset, personal instructions and an unsent draft, then turns the vault on. It also checks that what the app reads back does not change across a reload. Run it on the commit that becomes a release, or on an extracted release tree (copy `scripts/data-snapshot.mjs` and `tests/data/lib.mjs` into it), and commit the folder it writes.

Use `capture --encounter-fixture --out DIR` to capture a browser build that
writes both admitted characters and attributed encounters. The capture compares
the exact participant and event projection before and after enabling, locking,
and reopening the vault. The capture requires the raw plaintext encounter key
to disappear. The upgrade suite requests the encounter projection for fixtures
that carry it. Earlier fixtures retain their existing projection.

Use `capture --hosted-copy-fixture FOUNDATION --out DIR` for a snapshot that holds `plc.hostedCopy.v1`. `FOUNDATION` is a copy of
Platform's `foundation` folder: the build gets their module from it, and their library service runs on this machine during the capture. The
hosted copy is set up through the visible controls; its token is then replaced by one that never opened anything. The capture needs a
private build, because no released build has the module.

A snapshot is needed when a stored format changes (the format-coverage test fails until one exists from a build that writes it) and at least every 15 releases.

## A newer store, an older vault, then the newer build again

A store this build keeps (a user or setting key in `key-classes.mjs`) is unknown to an older build. If a person on the newer build writes it unencrypted, then opens an older build and turns the vault on there, the older build encrypts only the keys it knows: the newer store stays unencrypted in the browser's own storage. Back on the newer build the vault is on, so the key is read only from the vault and would look empty, and the old "Remove the unencrypted copy" cleanup would delete the only copy. What this build does (`chat/vault/vault.mjs`, `vault-store.mjs`, `vault-control.mjs`; tests `tests/vault-transition-history.test.mjs` (the focused one), `tests/vault-transition.test.mjs`, `tests/vault-transition-concurrency.test.mjs`, `tests/e2e/vault-transition.e2e.mjs`):

* **The evidence is the stored log, read back fresh.** A vault session exposes read-only replay evidence `history = { observedHistoryComplete, seenKvKeys }`, taken from the decoded records of the persisted log. `observedHistoryComplete` is true only for a non-empty log that starts at seq 1, is contiguous and in which EVERY record was decoded: a record that is unreadable, missing, or has no key (whatever its scope is called: any kv event can be appended under any key scope, so nothing is inferred from `c:` / `d:`) makes it false. The existing damaged / destroyed reporting is unchanged; it never claims "never seen". `seenKvKeys` is every key any `kv.set` / `kv.del` of that log names. Compaction renumbers the log (it then starts after seq 1) and drops deleted keys, so a compacted, empty, gapped, damaged or partly undecoded log proves nothing about absence. A marker's absence and the in-memory or unflushed state are never proof. No wire, event or database format changed.
* **Start-up reconciliation** runs inside `bootVault()`, after unlock and the writer claim and before any feature can read. Every decision is made against a fresh persisted replay, never against the session's memory. For each vaulted local key with an unencrypted value: *equal* to the vault is a verified duplicate; *different* is a conflict (both kept, the encrypted one is served, nothing is chosen for the person); *absent from the vault* is **stale** when it is a store every older reader migrates (`LEGACY_VAULT_KEYS`), is listed in `meta/recoveredKeys`, or is named by the stored history (it was encrypted and then deleted: it is never copied back, so deleting a character or encounter stays deleted). Otherwise it may be copied only when the whole history was observed and never names it (provably never encrypted); the copy goes through the one vault writer, the stored log is read back through the adapter with the raw vault key (a passkey unlock works, no passphrase is needed) and compared. The unencrypted copy is left in place.
* **Ambiguous means held, visibly.** A key that is absent from a compacted, empty, gapped or damaged history is *held* (`history-unproven`, `vault-damaged`), as is any key a read-only tab, a failed write, a read-back mismatch or a browser without an exclusive writer cannot copy (`read-only`, `no-exclusive-writer`, `write-failed`, `readback-mismatch`, `newer-format`, `readback-failed`). Reading a held key returns the unencrypted value (never null); writes, removals and `clear()` of it are refused (event `plc:vault-held-write`); cleanup never removes it. Retrying from Settings > Security cannot turn ambiguity into proof. A held key stays held until a start or retry that can prove it, or the person removes it by their own action outside this flow.
* **Only an exclusive writer changes anything in these multi-step transitions.** Copying a missing key, the recovery retry, cleanup and turning encryption off need the writer claim to be a real Web Lock (`claimWriter()` `supported: true`; `app.exclusive`). The fallback `{ writer: true, supported: false }` (no Web Locks) keeps ordinary vault use exactly as before, but these transitions refuse with `no-exclusive` and a read-only tab with `read-only`, before any adapter, raw-storage, marker or document write. The raw and encrypted values stay readable.
* **One transition at a time, and a fence.** Retry, cleanup and turning off run through `app.transition()`: two overlapping retries share one run; anything else that overlaps is refused as `busy`. Each captures the attached session and a lifecycle epoch (`app.fence()`, bumped by every attach and detach) and re-checks them after every await and before it changes anything: after a lock and unlock, or a session swap, even if the same session is attached again, the old action stops with `session-changed` and touches neither the replacement session, the raw storage nor the vault.
* **A retained stale plaintext copy is normal** (the person declined to remove it, then used the vault). A copy of a migrated store that differs because it was edited since stays quietly retained and the encrypted value stays in use; nothing is copied back and nothing is removed unasked.
* **Cleanup removes only verified duplicates.** "Remove the unencrypted copy" reads the stored vault back, compares each key, and removes a key only if it is equal and unchanged at the moment of removal (a copy that changed while the check ran is kept; a vault with unreadable stored parts verifies nothing). Everything else is kept and named. **"Permanently delete differing items…"** is a separate confirmation that says what it does: it deletes copies that differ from the encrypted value, and copies that are the only remaining item because the encrypted one was deleted or the copy is old. That is permanent deletion, listed as `discarded` (never as duplicate removal). A key the vault never held, an unreadable list and a newer-format value are never deleted. The old synchronous `removePlaintext(realLocal, realSession)` export now fails closed (it throws and removes nothing); `removeVerifiedPlaintext` is the only cleanup and needs `exclusive: true`.
* **Turning encryption off** needs the exclusive writer, checks the passphrase, reads the documents until they match the vault, then re-compares every raw value it would overwrite in the same synchronous step that writes them back (`restorePlaintext` refuses a value that differs from what was checked, a newer-format value, a differing copy of a newer store, an unreadable list). Held and unmatched raw values are left as they are. A raw value that DIFFERS from the encrypted one is never replaced by default, under any key name (c removed the earlier exception for the stores every older reader migrates: the code cannot know why a differing copy exists, and it may be the only record of something the person wrote): `disable` throws `conflict` listing the keys and changes nothing, and the Security dialog says so. Replacing them is a separate explicit choice, `disable(passphrase, { replaceDiffering: true })`, behind a second confirmation that says the old text of each such item is lost for good; it replaces exactly the raw text that was seen, still refuses a value that changed since, and never touches a value the vault does not hold, an unreadable list or a newer-format value. Everything after the vault's own detach is fenced by the lifecycle counter that detach produced (`app.epoch`): a replacement session attached while documents are being written stops the old action before it clears the replacement's vault or marker. With typed encounter records (T542) the records are first written back into the plain ledger `plc.encounters.v1` in one verified step under the conversation lock and the writer lease (`withTypedRecordsOff`, `docs/ENCOUNTERS.md`); a differing unencrypted ledger, a newer version's records, a pending typed write that cannot be settled or an unreadable index refuse and change nothing, and a failure after the conversion takes the plain ledger out again. No storage format changes.
* **Writes check the lifecycle where they actually start.** A multi-step action passes its fence as a guard (`session.setKv(key, value, { guard })`; an adapter mutator takes `{ guard }`, `replaceLog` a `guard` beside `add`). A guard authorizes only by returning exactly `true` (false, undefined, any other value, a Promise or a throw refuse; no guard keeps every existing caller). The session asks it after its own crypto, immediately before the append (and refuses a locked session there), failing with `session-changed` and storing nothing. The IndexedDB adapter asks it (1) after the awaited open, in the same synchronous run that creates the readwrite transaction, and (2) again at the transaction's activity: a transaction queued behind another has requested nothing yet, so a cheap read is queued first and when its callback fires (the transaction is running) the guard is asked again and the transaction is aborted before the mutation is placed. Once the guard was true at activity the mutation is placed in that same callback and the transaction commits: that commit cannot be taken back, and its completion may be reported after the page has locked (a notification, not a new start). A write that became durable before the lock (or before its guard stopped authorizing, with the session still unlocked) but whose completion arrives after that is not applied to the in-memory state: the stored record stays (it was legitimate when written), its sequence is reported, and nothing is rehydrated into a locked or obsolete session. No wire, schema or stored-format change; the memory adapter checks on entry. Evidence: `tests/vault-transition-root-gates.test.mjs` and the real-browser `tests/helpers/vault-transition-idb.mjs` (delayed open, held prior transaction, cached open, queue order, measured guard/transaction/request order).
* **The writer lock is a lease that can be given back.** `claimWriter()` returns a handle tied to the Web Lock callback it was actually granted: `owned` is live, `release()` resolves that callback's hold and waits until the browser's own request has completed (the lock is physically free when it resolves), idempotent, and it can only end its OWN request (an old handle never ends a newer lease of the same or another page). A refused claim, and the no-Web-Locks fallback, are never `owned` and their `release()` does nothing. `waitUntilFree()` of a refused claim queues a temporary request that is given up the instant it is granted and tells only after that request has finished: it keeps no lock and never turns a read-only page into a writer (`stopWaiting()` cancels it). `app.attach(session, { lease })` keeps the exact handle; `app.exclusive` is read from it (supported and still owned), `app.lease` exposes it, `detach()` forgets it but never releases it. **Turning encryption on** claims the writer BEFORE any vault is created (another owner: `read-only`; no Web Locks: `no-exclusive`; nothing is written either way), runs as the scoped `enable` transition from an inactive epoch and, if anything attached meanwhile, stops and gives back only its own claim. **Turning encryption off** captures its own handle with its fence and releases it only after the documents, the vault clear and the marker are done and the post-detach epoch is still its own; a wrong passphrase, a `conflict`, a busy refusal and a read-only page release nothing. If the work fails after the own detach and the stored vault is still there, the same session is attached again with the same handle (the page is not left treating a protected origin as plain), without rolling back what was already written and never over a replacement session. No persisted key, wire format or schema changed. Evidence: `tests/vault-writer-lease.test.mjs` (provided-contract Web Locks table, `tests/helpers/web-locks-fake.mjs`), the real-browser `tests/helpers/vault-writer-lease-browser.mjs` and `vault-writer-lease-concurrency.mjs`, and the unchanged visible `tests/e2e/character-lifecycle.e2e.mjs`.
* **Session keys** are never copied; they are compared at cleanup time, with the remember-keys rule (a token that is not remembered counts as matching).
* **Not claimed.** An older build cannot be made to encrypt a store it does not know, so the period it runs with the vault on leaves that store unencrypted. A future publication needs a reader/classification release before the writers are enabled by default (two-release rule above); that is publication staging, not done here. Rich backup/transfer (T428) is a separate task. The production key table does not yet list the two new stores (the task coordinators add them); the tests use a scratch copy of `chat/vault/` whose table has them. Browser, data-upgrade, file and preset qualification of this change is outstanding. Old builds are not protected by any of this: a build without these guards still writes and deletes however it always did; nothing here is a backward binary protection. A held key has no in-flow adopt choice yet, and an unequal retained copy that survives compaction can only be replaced through the explicit choice.

## Release gate

The Release workflow starts after a production deploy. Before it tags anything it waits for the **Data upgrade** workflow (`.github/workflows/data-upgrade.yml`, which runs the two browser suites on every push to `main` and `dev` and every pull request) to pass for the same commit. A failure or a missing run means no release.

## A saved choice of a model that is no longer offered

`plc.models.v1` keeps its format. When it names a model this version withholds (`lfm`, LFM2.5-2.6B, since 2.x), the app reads it, never rewrites or removes it, says "not available in this version" (Settings > Models) and uses the starting model for now, never a provider. The choice is replaced only when the person chooses another model. Files of that model already on the device are listed under Settings > Models and Storage and backups, each with Remove. `tests/withheld-choice.test.mjs` holds it; the data snapshots that name `lfm` must still load unchanged (`data-upgrade.e2e.mjs`).

## The image model's download request (T1594, 2026-12-15, no format number raised)

Settings > Models can download the on-device image model (Tiny SD). That adds one key, `plc.imageDownloadIntent.v1` (local storage, class `plain`, format 1, since `unreleased`; the test key `plc.test.image` is development-only). It is written by the shared download recovery only while a download is pending and removed when it finishes, is cancelled or fails for good; it holds a request id, the model reference and `"kind":"image"`, never a prompt, picture or key. It is new, so no earlier build reads or rewrites it (a build that does not know a key leaves it alone), and its format is 1, so `plc.formats.v1` is not raised and this is not a format change in the sense of "Changing a stored format". The model files are in OPFS under `plc-image-models`, which no earlier build touches. What remains: the first release that carries it gives `since` its `vX.Y.Z` in the inventory; a data snapshot that holds this key is not needed (it exists only mid-download) and none was captured. The format change that does need two releases and a snapshot is the picture in the thread (T1596, docs/IMAGE-GENERATION-PLAN.md section 6 and 15).

## The More models list (T2898, 2026-12-15, no format number raised)

Settings > Models > More models adds one key, `plc.moreModels.v1` (local storage, class `plain`, format 1, since `unreleased`). It holds the person's choice to show the list and the last verified copy of the model source's public catalogue and manifests (so the list works offline); it is read and written through `appLocal` and is dropped when the model source it was read from is not the configured one. It holds no chat, prompt or key. A build that finds `format` above 1 leaves it unread and unchanged. The class is `plain`, so `tests/data-fixtures.test.mjs` asks for no snapshot; a snapshot becomes required if the key is ever made `setting` or `user` (for example to keep a chosen discovered model), and a format change then ships in two releases as everywhere else. Nothing else is stored: the downloaded files are in their own private folder (`plc-discovered-models`), found again by listing it.

## Commands

```sh
node tests/e2e/data-upgrade.e2e.mjs     # every snapshot into the current build
node tests/e2e/format-guard.e2e.mjs     # newer data is left alone
node --test tests/data-formats.test.mjs tests/data-fixtures.test.mjs
node scripts/data-snapshot.mjs capture  # a new snapshot
```

**Pictures in the thread, release N (2026-12-15, T1596).** This build reads the message field `pictures` (records only; the bytes are `plc-docs` documents of kind `picture`), keeps it through every save, export and rich backup, and counts the documents it names as in use, so neither its start-up prune nor the storage screen's "Delete unused" removes a picture. It writes no picture. It is step one of the two releases: the build that first writes pictures ships after this one is in production, and the data snapshot is taken from that build (docs/IMAGE-GENERATION-PLAN.md section 6).

**Pictures in the thread, release N+1 (2026-12-16, T1596).** Release N has been in production since 2026-12-16 (`f088a36`). This build writes pictures: a message's `pictures` records and their `plc-docs` documents of kind `picture`. No storage key is added or changed in format. The data snapshot taken from this build holds a chat with a drawn picture, so every later build is checked to keep it.

**What was sent, release N (2026-12-22, T3432).** This build reads the message field `requests`: a list of at most 40 records of the requests that went to a connected provider for that prompt (`chat/core/request-record.mjs`: receiver origin, model, time, counts by kind of data, state). It checks and bounds the list, and keeps it through every save, the chat history file, both backups and a restore. A damaged record is dropped and its message stays. A copy of a chat marks the records as copied, and a chat given to or taken from another person goes without them. Two tabs that record on the same prompt are joined by record id (`chat/encounters/thread-patch.mjs`), so a record is never the reason one tab's save is refused. This build writes no record and shows none. It is step one of the two releases: the build that first writes a record ships after this one is in production, with a data snapshot taken from that build. No storage key is added and no format number is raised.

**What was sent, release N+1 (T3432).** This build writes the records (`chat/core/request-recorder.mjs`, called from `chat/core/sender.mjs` and `chat/pictures/pictures.mjs`) and shows them as "What was sent" under the prompt. It must not ship before release N is in production. A record is stored as `unknown` in the save that precedes the request, and settled to `acknowledged` when an HTTP response arrives; `authorized` and `sent` are not written, because the browser cannot prove them, but a reader keeps such a word. No storage key is added or changed in format. The data snapshot is captured from this build: its chats are answered by the stand-in provider, so it holds real records.
