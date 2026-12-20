# T1598 browser qualification, 20 December 2026

The baseline was PLC 2.0.0 at `7be81bf552576e8874ed47a1fe66d4551ed7d6f3`.
The runs used Node 22.23.5 and Playwright Chromium headless shell
147.0.7727.15 on boiler with isolated browser contexts and ports. This was
a shared 12-core host. Its load averages were 3.29, 3.00, 2.78 before the
batch and rose to 44.41, 20.98, 9.73 during concurrent work. These are
functional checks. There are no timing or throughput claims.

## Pictures, keyboard and storage

The new focus assertion in `drawn-pictures.e2e.mjs` failed on the baseline.
Stop was visible but lacked focus. With the first-mount focus change in
`chat/pictures/pictures.mjs` applied to that baseline, the suite passed.
Stop had focus, the progress area had no running animations under reduced
motion, and the image alt text included the prompt. Stopping left no picture
document. Under load, the original suite also timed out on a reload during setup, and
a separate run hit a reopened Storage dialog. The revised suite waits for a
drawing step before interrupting the engine and closes the refreshed Storage
dialog once deletion has removed its picture row. It uses a canvas fixture and small substitute model files
with the real application, OPFS, IndexedDB and vault.

With encryption on, the test drew a PNG. It compared the complete data URL
after turning encryption off and reloading, then again after turning encryption
on and unlocking a fresh page. Both matched. After moving the conversation to
Recently deleted, deleting permanently and waiting for vault compaction, a
fresh unlock found neither the conversation nor the PNG by document ID.
The integrated Chromium rerun also checked the document key in the unlocked
vault and scanned the encrypted log for that key ID. Both were present before
deletion and absent after compaction and a fresh unlock.

### Interrupted cleanup

An early run reloaded as soon as the chat storage key cleared. The PNG was
readable after deletion and unlock. A separate Chromium probe paused deletion
of the unencrypted document database and reloaded the page. On the old path,
a direct read of that database still returned the original PNG even after
removing the encrypted picture. This reproduced a separate copy outside the
vault. It does not establish which copy the first run read.

Cleanup now waits for document database deletion before clearing the keys
that make the warning and retry available. A blocked deletion reports a
failure. The browser regression interrupts that operation during the second
migration, reopens Settings, verifies the warning, and retries. After the
retry, deletion, compaction and fresh unlock, the plaintext database was
absent. The encrypted document, its key and the log records for that key
were absent too. A separate interruption after chat removal but before
document removal exercised startup pruning and the following compaction.

A person who interrupts cleanup needs to finish it from Settings. These
checks establish application behavior on the tested paths. They do not
establish forensic erasure or remove copies kept by earlier versions.

The `image-memory` suite exercised the real manager with substitute residents.
With One model at a time on, the chat resident unloaded before the image
resident loaded and vice versa. With it off, both stayed loaded. Explicit
unload released the image resident.

## Saved data and files

The production-mode baseline passed all 18 snapshots in `data-upgrade`.
The 17 snapshots preceding picture storage and the first picture snapshot
(`018-v0.108.1-83ed652`) each passed plain and encrypted startup, write and
restart checks. The picture snapshot came from the real writer at `83ed652`.

All seven saved-file snapshots passed. History import restored each conversation.
The protected backup from `01b302a` also restored the complete PNG and digest.

We used `scripts/file-snapshot.mjs capture --rich-backup` with data snapshot
018 on the baseline to export a protected backup with documents and saved
identities. The outer format was `plc-encrypted-backup/1`, the inner format
`plc-backup/2`. The current reader restored the exact PNG data URL, digest and
message reference. A production-mode build of `7938ec6`, which reads only
`plc-backup/1`, refused that same file after unlock in one dialog. It explained
that a newer version made the backup and no changes were made. User local
storage stayed unchanged and no documents appeared. The old dialog repeats
the sentence about no changes. The newer format here comes from opting into
saved identities. A picture alone does not force the newer format. Chat history
JSON carries the message record. A protected backup including documents carries
the PNG.

## Scope and reproduction

Run `npm run e2e -- data-upgrade file-import drawn-pictures image-memory`.
The first two exercise production-mode readers. The drawing and resident
fixtures require the development hooks. The separate comparison with the
older reader used the same synthetic encrypted file in both browser contexts.
The private qualification folder `t1598-browser-20261220` contains the logs,
comparison scripts and synthetic backup. No person judged picture quality.
These tests do not demonstrate real graphics hardware, model output, screen
reader behavior or any device beyond the browser tested.
