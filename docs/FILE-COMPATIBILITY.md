# File compatibility

People keep files outside the browser: the chat history file, the passphrase-protected backup, the settings file or link. They are opened months later, in another browser, or in a self-hosted copy that runs a different version. The promise is the one made for stored data (`docs/DATA-COMPATIBILITY.md`): nothing the person saved is lost or misread because versions differ.

## The files

| File | Format | Written by |
| --- | --- | --- |
| `chat-history.json` | `plc-history/1`: `{ format, exportedAt, app, threads }` (before it, a bare list, still read) | Settings, Transfer chats, Export saved conversations |
| `*.encrypted.json` | `plc-encrypted-backup/1`, holding a `plc-backup/1` (chats, projects, memory, presets, kept character looks (an optional `looks` section, added with `plc.presentations.v1`; a reader that does not know it ignores it), preferences, optionally documents) | Protected backup |
| `private-local-chat-settings.json`, transfer links | `plc-settings-transfer/2` (`/1` was never written; earlier links and files are read as the legacy forms, links only when pasted) | Transfer settings |
| `private-local-chat-recovery.json`, `hosted-copy-*.json` | `plc-hosted-copy/1`, told apart by `kind` (`docs/HOSTED-COPY.md`). Only a build with Platform's module writes it; no released build has one, so no file snapshot holds it yet (`NOT_YET_RELEASED` in `tests/file-fixtures.test.mjs`) | Hosted copy (Settings, Data controls) |
| chat links (`#chat=`) | `plc-chat-link/1` (earlier `?title=&system=&prompt=` links are read when pasted) | Chat menu, Copy link |

`chat/transfer/file-formats.mjs` is the table (`FILE_FORMATS`: the number this build writes, the first number ever written, and the name used in messages). A file names its format as `name/N`; the history file and the backup also name the build that wrote them (`app.version`, `app.commit`).

## The rules

1. **Every build reads every format any earlier build wrote, for good.** Unlike stored data, which may use a stepping stone, a file is kept for years. A reader for an old number is never removed.
2. **A file from a newer format is refused whole.** `refuseIfNewer` runs before anything else is judged, on the file, again on a backup after it is unlocked, and in the settings reader. The message is the same sentence for every kind of file: it was made by a newer version, nothing was changed, update the app and try again. It is never half-imported and never called "not a backup".
3. **Nothing is lost on the way in.** `normalizeThread` and `normalizeMessage` keep fields they do not know (plain data only, at most 40 fields and 20 KB per chat or message, never `__proto__`, `constructor` or `prototype`), so a chat that passed through a newer version, or a file made by one, comes out whole when it is saved or exported again. Fields the build handles itself are never overwritten by this. The records of what was sent to a provider (`requests` of a message, T3432) are read by `chat/core/request-record.mjs` in the history file and in both backups: a damaged or oversized record is dropped without a notice and its message is kept; small plain fields of a newer version are kept.
4. **An import into something held read-only says so.** When the chats in the browser were written by a newer version (`docs/DATA-COMPATIBILITY.md`, "Newer data is left alone"), an import is refused with that reason; the extras of a backup (projects, memory, presets, preferences, documents) that a newer version owns are skipped and named, item by item.
   The preferences of a backup (standing instructions, Enter sends, reading voice and speed: `chat/transfer/prefs-restore.mjs`) come back the same way as the other extras: a value the person has already chosen here is kept, one not chosen here is taken (an explicit Enter sends = off counts as a choice, "not chosen" is `null`), and a value of the wrong type or outside the speed range is skipped; valid text such as a voice id is kept exactly, never cut or rewritten. The write is made by `chat/assistant/prefs-store.mjs`, the one writer of `plc.prefs.v1`, which the manual settings changes use too: under the Web Lock `plc-prefs`, against the preferences stored now, field by field. A browser without Web Locks, a read-only tab or a lock that stays taken does NOT write (the restore is refused with a plain message and nothing changes); a field another tab changed first is kept and a stale manual change to it is reported, not written over it.
5. **What does not come back is named.** After a restore one message lists every item that was in the backup and is not here now (chats and messages that cannot be read, projects, memory, presets, character looks, preferences, documents), by name and with the reason. An item that was already here is not in the list, and a complete restore shows no message. One part that fails does not stop the others.
6. **Reading a file never overwrites.** Import adds. Adding the same file again adds nothing: a chat that arrived as a copy ("... (imported)") is recognised. Replacing all chats is a separate, confirmed choice that offers a backup first.

## Checking a saved backup

**Check a saved backup**, beside the import button under Transfer chats and backups, opens a file with its password and shows what is in it: the date it was saved, the number of chats, documents, characters, presets, remembered items and projects, what is damaged, and which files or characters the chats mention that the file does not hold. It stores nothing and imports nothing.

It reads with the code the import uses: `parseFile` and `openContents` in `chat/history/history-io.mjs`, and `chat/transfer/backup-contents.mjs` for the parts of a backup. A new part or format is added there once, and both follow. A check does not find what only a write can show, such as full storage or a preset name that is already in use.

## Protected rich backup

Choose **Include saved characters and conversation records** under Protected
backup to write an encrypted envelope containing `plc-backup/2`. Without that
choice the app still writes `plc-backup/1`. The rich closure binds transcript,
character and encounter records by identity and digest. Character resources are
checked against the admitted package bytes. Missing character dependencies and
optional resource omissions are shown before restoration.

Restore saved identities keeps stable IDs and refuses conflicting records.
Copy conversations assigns new conversation and encounter IDs while retaining
their historical links and references to saved characters. Live bindings,
holders and credentials are excluded. Temporary chats remain in memory.

With the vault enabled, the character compare-and-set and the conversation
projection commit together. In a plain profile, the character store commits
first. If the conversation write is interrupted, retry the same backup.
Previously saved identical characters are reused. The conversation writer
recovers or rolls back the transcript and its encounter records together.


## Changing a file format

1. Add the new number to `FILE_FORMATS` and keep the reader for the old number.
2. Make the new build write the new number and `app`.
3. Capture a snapshot from the release that writes it (below) and commit it. `tests/file-fixtures.test.mjs` fails until every number from `first` to `current` was written by some snapshot. A number the code writes that no release has written yet is listed in `NOT_YET_RELEASED` in that test (today `plc-history/1`); the first snapshot of a release that writes it removes the entry, and the test fails until it does.
4. A snapshot is also needed at least every 15 releases.

## Snapshots

`tests/fixtures/files/<n>-<release>-<commit>/` holds the history file, the protected backup and the settings file as a real release wrote them, and `meta.json` (the formats, the passphrase `correct horse`, and the data snapshot they were made from, so the expected content is known). Capture with the real app in a real browser:

```
node scripts/file-snapshot.mjs capture [--release v0.57.0] [--commit <full sha>] [--out tests/fixtures/files] [--data <data snapshot>]
```

With `--hosted-copy-fixture <Platform's foundation folder>` it also holds the four files a person carries for a hosted copy, made through the visible controls at Platform's library service on this machine.

Run it on the commit that becomes a release, or on an extracted release tag (copy `scripts/file-snapshot.mjs`, `tests/data/` and `tests/fixtures/data/` into it and set `GITHUB_SHA` and `SOURCE_DATE_EPOCH` when it is not a git checkout).

## Tests

- `tests/file-formats.test.mjs`: format names and states, the refusal sentence, the history file, the settings reader, kept fields and their limits.
- `tests/file-fixtures.test.mjs`: the set is numbered, complete for every number the code reads, matches the data it was made from, holds nothing readable in the protected backup and no API key, and is at most 15 releases behind.
- `tests/backup-check-restore.test.mjs`: what a restore did not bring back is named; every released backup restores and checks without a problem; a check or a wrong password writes nothing.
- `tests/e2e/backup-check.e2e.mjs`: the same through the visible controls, with everything the browser stores compared before and after a check.
- `tests/e2e/file-import.e2e.mjs` (workflow **Data upgrade**, which the Release workflow waits for): each snapshot's three files opened through the app's own import in an empty browser with nothing missing; a wrong passphrase imports nothing; newer files are refused and nothing is written; this build's own export opens again with unknown fields kept; an import into chats held for a newer version is refused.
