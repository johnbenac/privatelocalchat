# A sealed copy in a library service (T3426)

`chat/recovery/hosted-copy.mjs` is the part between our backup and Platform's module `hosted-browser.mjs` (its `foundation/private-archive/BROWSER.md` states the interface, T3642). That module seals, signs and speaks with the service; it is handed in as an argument and is not in this repository yet.

**Where the module comes from.** Every build has Platform's module, vendored in `vendor/hosted-copy` and pinned in `vendor.lock.json` (component `hosted-copy-browser`, from Platform's commit 9c23052). `scripts/hosted-module.mjs` is the one place that says so (`PINNED`). For a test, a developer's machine can name another version's folder with `PLC_HOSTED_MODULE=<foundation>`; a build in CI refuses that. The page loads the module only when Data controls is opened, and it asks nobody anything until the person has entered a service and a token.

**Never go back to b4e4f29 or 8c44a9b.** There a broken newest copy blocks restore, revoke and changeRecovery, and `deleteOlder` can delete the last good copies.

## The screens

Settings > Data controls > Hosted copy, and nowhere else (`chat/recovery/hosted-copy-ui.mjs`). Nothing is loaded before the person opens Data controls, and nothing is asked of a service before a button is pressed.

- **Set up**: for a service of the person's own its address and token; whether documents go too. The first copy is saved, then the recovery key is shown with a button for the recovery file. "Test the recovery" is offered there and stays in the section. It is never required.
- **Save now** and **Restore**. There is no automatic saving.
- **Add a device**: three texts are carried by hand, copied or as files: the invitation to the new device, its request back, the answer to it. The person compares the code on both screens. The codes are Platform's names of the devices; their data holds no other name, so the list shows the codes and which one is this device.
- **Remove a device**: then offers to enter a new token and to delete the older copies, because a removed device can still open those.
- **Recover**, **Make a new recovery key**, **Check the newest copy**, **Enter a new token**, **Turn off here**.
- **A newest copy that is of no use** (missing, damaged, wrong device list, cannot be opened): the managing device goes back to the newest copy that works. The section then lists every copy that was passed over, with its time, its device and the reason, until the person presses "I have read this" (`skippedSeen` in the record). A chat that was only in a skipped copy is missing until a device that has it saves again. Any other device only gets the error, which names the managing device. When no copy at the service is of use, Save now on the managing device puts its chats on top (`publish` with `after` the copy the error names) and says that no earlier copy could be used.
- **Older copies** can be deleted only after the newest one was fetched, opened with the right device list and read whole as a backup (`checkNewest`). `deleteOlder` looks once more in the same step. A look that had to go back to an older copy counts as not good. If the newest is not good, nothing is deleted and deleting is not offered, because an older copy may be the only good one. A copy that another device saves between this look and the deletion is not looked at.
- When the newest copy is broken, every step says so and says what did not happen (`NEWEST_BROKEN`): the device was not removed, the key was not changed, no copy was deleted.
- A device this one does not know (`signer_unknown`) is never accepted silently: its code is shown and the person decides.

The texts and the recovery file are `plc-hosted-copy/1` (`chat/recovery/hosted-files.mjs`), told apart by `kind`: `recovery` (address, library, recovery key, kit), `invitation` (address, library), `request` (library, code, request), `answer` (library, kit). The token is in none of them. The record remembers which devices and key the last recovery file was saved for, so the section can say that the file is old.

**The test of the recovery changes nothing.** It opens the newest copy as a device that has the recovery key, with `joinHosted` and `restore`, which only read, and keeps that device's record in memory. It shows the view of "Check a saved backup". `recoverHosted` is not used, because that replaces every device.

## Signing in

`chat/recovery/library-sign-in.mjs`. When the site names a library service beside its identity provider (`libraryOrigin`), the section offers **Sign in** first, and "A service of your own", with address and token, folded below. Without one there is only the latter.

- The page goes to the provider and comes back to `/connect/return`, the same way as Settings, Connections. A note in the session storage says that this return is for the hosted copy; it is taken once, within ten minutes, and starting a connection removes it. Then no identity is linked.
- The provider's statement goes at once and once to `POST <service>/library/v1/session`. The service checks it, not the app. The answer is a token for about twelve hours, kept in the page's memory only. After a reload, or when the service answers 401, the section shows Sign in again.
- A copy made with a sign-in says so in its record (`signIn: true`, no token). Its token goes to the site's service only: an invitation or a recovery file of another service is refused (`service_other`).
- With a sign-in a removed device can still sign in as the person, so the text after a removal is about deleting the older copies and removing its passkey.
- **Delete the hosted copy** (managing device) deletes the whole library, `deleteAll()`. It is needed before the person deletes the account at the provider, because that does not delete it.
- Who may use the service, and its limits, are the service's: `not_admitted`, `quota_exceeded`, `rate_limited` each have a sentence.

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
| the device seeds (three times 32 random bytes) | They must outlive the page. Vault on: sealed like the chats. Vault off: readable in the browser's storage, beside the chats they protect elsewhere. The screen says this. |
| the service's address and token | The token is treated like a password. With "Remember my API keys" off in the vault it is kept for the visit only. With a sign-in it is never stored. |
| Platform's pin record | It must change together with the rest, and be gone together with it. Platform's own IndexedDB store would lie outside the vault. |
| the name of the copy the chats here were made from, its time, a digest of what was last sent, and short digests of the chats' titles and places in that copy | So that a newer copy is never replaced unseen, unchanged chats are not sent as new, and the side that changed a title is known. |

- A write counts only when the vault has stored it, and it is refused when the vault was locked, turned on or turned off since the action began.
- **The recovery key is never stored.** `newRecoveryKey()` makes it before anything else; `start` takes only its public half. It is not a recovery code for the vault: it opens the hosted copy only.
- A backup and an export name their parts one by one, and this record is not one of them. Errors carry a fixed sentence and a code, never the first error, which could quote a chat, an address or a header.
- One action runs at a time among all tabs (Web Lock `plc-hosted-copy`). A tab that cannot save does nothing.

- The texts of the screens never show the token. The recovery key is on the screen once and in the file the person saves.

## Tests

- `tests/hosted-copy.test.mjs`: the real backup, merge and vault code with a small stand-in for Platform's module. Concurrency: seven tabs of five devices at the same moment, 20 rounds (`CONC_REPEAT`), no chat lost; one chat continued by two tabs of each of two devices, 20 rounds; a stop at every storage write and on both sides of the commit.
- `tests/joined-chats.test.mjs`: the joining rule, and 1500 random histories on three devices (`JOIN_HISTORIES`, `JOIN_SEED`): no message lost, no chat here cut, and it settles.
- `tests/e2e/hosted-copy.e2e.mjs`: opt-in, Platform's module (65a7f4b or later: it has `status()` and tells a removed device so) and a real service on this machine, in Chromium. It needs `PLC_PLATFORM_FOUNDATION` and `PLC_HOSTED_SCRATCH`; its header says how to run it.
- `tests/hosted-module.test.mjs`: what a build publishes of the module, that it is the vendored one, and that CI refuses another.
- `tests/e2e/hosted-copy-settings.e2e.mjs`: the screens in the real page. Without variables it checks that a build without the module shows and loads nothing. With `PLC_PLATFORM_FOUNDATION` and `PLC_HOSTED_SCRATCH` it drives the visible controls against a real service: two devices and a chat that goes on on the screen, removal, a new key, recovery, the test of the recovery, vault on and off, and a phone's screen.
- `tests/library-sign-in.test.mjs`: the exchange, the note over the way, and every refusal.
- `tests/e2e/hosted-sign-in.e2e.mjs`: opt-in like the suite above. The whole journey with a sign-in in the real page: refused, accepted, first copy, reload, an ended sign-in, a second device, recovery, deletion. The provider and the exchange are stand-ins.
- The folder `021-v0.121.0-22deebe` in `tests/fixtures/data/`: a stored record from a real build with the module, loaded into every later build (`docs/DATA-COMPATIBILITY.md`).
