# A sealed copy in a library service (T3426)

**Prototype. No screen offers it and the page does not import it.** `chat/recovery/hosted-copy.mjs` is the part between our backup and Platform's module `hosted-browser.mjs` (its `foundation/private-archive/BROWSER.md` states the interface, T3642). That module seals, signs and speaks with the service; it is handed in as an argument and is not in this repository yet.

## What is copied

The existing backup, `plc-backup/1`, as its plain JSON text: built by `buildBackup` (`chat/transfer/backups.mjs`), read by `openContents` and brought in by `addContents` (`chat/history/history-io.mjs`) with the joining rule below. There is no second format and no second reader. Platform's module seals it on the device, so our own passphrase envelope is not used. Saved characters and conversation records (`plc-backup/2`) are not in it.

- Documents are left out unless the person asks. Once a copy holds documents, later copies keep them.
- The chats are taken from storage, not from the tab's memory, because another tab may have brought a newer copy in.
- Content over 511 MiB is refused before anything is sent: the service takes 512 MiB, and the seals and the device list need a little of it.
- With no saved chat there is no copy: an empty browser must not replace a full copy.

## When another device saved in between

`publishNow` restores the newest copy, brings it together with the chats here (next section), and publishes the result with `after`. At most six tries; then it says so, and what came in stays. The name of a restored copy is stored after its chats are. A stop between the two only means that the same copy is brought in once more.

If a chat, document, project or remembered item of the newest copy could not be put back here, the copy is **not** replaced (`copy_incomplete`, with the list). `leaveOut: true` goes on anyway. A preset, look or preference that differs is told and does not stop it.

## The same chat on several devices

`chat/recovery/joined-chats.mjs`, only for the hosted copy. The import of a file keeps its own rule: nothing already here is changed.

- A chat that only went on elsewhere **goes on here in place**. If the one here is ahead, it stays. A chat here is never cut.
- If both went on differently, **both stay**: the one from the copy arrives as "... (imported)". An edited message and a deleted message in the middle count as different. Both can then go on in place on every device; neither arrives a second time. The id of the second one is made from the first one's (`<id>~<12 hex digits>`), which is how it is found again.
- A reply that stopped early and went on elsewhere is the same reply: the longer one is kept. So is a regenerated answer, because it keeps the earlier answers. Regenerated differently on both sides, or regenerated here while the chat went on there: both chats stay, and no answer is lost. Which answer is shown is each device's own.
- Title, project, pin, archive, trash, summary, preset and the messages left out: the side that changed it since the copy both know wins. When both did, the chat that was used last. A rename does not count as use, so with two renames the later one does not always win. The record keeps short digests of these fields of that copy (`marks`) to tell who changed what.
- Instructions and the canvas are the person's own text: if both sides changed one, both chats stay.
- A chat put in the trash on one device and continued on another stays out of the trash.
- The records of what was sent to a provider (`requests`) are joined by record; one with an answer is not replaced by the same one without.
- While a reply is being written in a chat that would change, nothing is brought in (`reply_running`).
- It is decided on the saved chats. If another tab changed the same chat in between, the save is refused as every such save is (`not_saved_here`).
- Deleting does not travel. A chat deleted here comes back when another device that still has it saves. The same holds for the last messages of a chat.

## Where the secrets are

One record, `plc.hostedCopy.v1` (class `user`, owner `chat/recovery/hosted-copy.mjs`), read and written only through the vault's store:

| In it | Why there |
| --- | --- |
| the device seeds (three times 32 random bytes) | They must outlive the page. Vault on: sealed like the chats. Vault off: readable in the browser's storage, beside the chats they protect elsewhere. The screen must say this. |
| the service's address and token | The token is treated like a password. With "Remember my API keys" off in the vault it is kept for the visit only. With a sign-in (`token` as a function) it is never stored. |
| Platform's pin record | It must change together with the rest, and be gone together with it. Platform's own IndexedDB store would lie outside the vault. |
| the name of the copy the chats here were made from, its time, a digest of what was last sent, and short digests of the chats' titles and places in that copy | So that a newer copy is never replaced unseen, unchanged chats are not sent as new, and the side that changed a title is known. |

- A write counts only when the vault has stored it, and it is refused when the vault was locked, turned on or turned off since the action began.
- **The recovery key is never stored.** `newRecoveryKey()` makes it before anything else; `start` takes only its public half. It is not a recovery code for the vault: it opens the hosted copy only.
- A backup and an export name their parts one by one, and this record is not one of them. Errors carry a fixed sentence and a code, never the first error, which could quote a chat, an address or a header.
- One action runs at a time among all tabs (Web Lock `plc-hosted-copy`). A tab that cannot save does nothing.

## Tests

- `tests/hosted-copy.test.mjs`: the real backup, merge and vault code with a small stand-in for Platform's module. Concurrency: seven tabs of five devices at the same moment, 20 rounds (`CONC_REPEAT`), no chat lost; one chat continued by two tabs of each of two devices, 20 rounds; a stop at every storage write and on both sides of the commit.
- `tests/joined-chats.test.mjs`: the joining rule, and 1500 random histories on three devices (`JOIN_HISTORIES`, `JOIN_SEED`): no message lost, no chat here cut, and it settles.
- `tests/e2e/hosted-copy.e2e.mjs`: opt-in, Platform's module (65a7f4b or later: it has `status()` and tells a removed device so) and a real service on this machine, in Chromium. It needs `PLC_PLATFORM_FOUNDATION` and `PLC_HOSTED_SCRATCH`; its header says how to run it.
