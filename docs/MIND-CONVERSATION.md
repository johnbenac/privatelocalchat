# A conversation with a mind on this computer (board T953)

A thread kind (`thread.mind = { name, address, resident, encounter, participant, timeoutSeconds, ignoreRefusalsBefore }`, and for a relay also `via: 'relay'` and `channel`) whose other side is a running mind reached
through the message handoff contract, over HTTP on the same computer or through a relay (`chat/channel/`). The mind is not a model: nothing in the app answers in her place, shows typing dots or a placeholder, and nothing answers an unasked word.

* **Entry**: composer "+" menu and Explore, "Talk with a mind on this computer". Shown everywhere; where the page cannot reach loopback (`canReachLoopback`) Open is disabled and the sentence is shown.
  First use opens setup (`plcDialogs.open`); later it selects the existing conversation. "Connection" in the thread reopens setup.
* **Screen** (`chat/mind/mind-screen.mjs`): the name as the h1, the fixed sub-line, the status line (polite region; failures in an assertive one), the messages, the composer (disabled with the reason, never hidden).
* **States** (`mind-model.mjs`, `statusOf`): available, unavailable (a refusal), unreachable (no answer), blocked (the browser refused: an https page calling http loopback), outcome unknown (hatched marker on that
  message), not admitted, and checking. The receipt words are ONE object, `RECEIPT_WORDS`, for the owner of wording.
* **Storage** (T966): both sides are ordinary messages of the chat; hers carry `mind.occ` (source + id) and a message id made from it, so a reload, a repeated poll or a second tab writes a word once. Deleting the chat
  deletes her words (the vault compacts as for any chat). `plc.mind.v1` holds bookkeeping only (ids, receipts, cursor): no words. **Records (T1649)**: the encounter ledger observes these chats with the shapes it already has (no new key, no new record kind): she is ONE agent participant per resident-and-encounter the person configured (`standing: asserted`, `individualId` = the resident id: opaque, never proof; pointing the chat at another resident or encounter makes a NEW participant, so her new words are never attributed to the old one), her words are EXTERNAL expressions under HER OWN occurrence (`mind.occ`, so a replay, a reconnect or a second tab is the same event), her own word for how an utterance ended is kept as given (`sourceOutcome`; an interrupted utterance, and one she could not finish, are `interrupted`), the person's party label and her resident id are mapped as holders of the two participants, and the handoff's encounter id IS her participant's provenance note, exactly (the chat also keeps it as `thread.mind.encounter`); the full rules are in docs/ENCOUNTERS.md. The ledger claims nothing about delivery: that is the receipts' business. Deleting the chat deletes the records with it; a temporary conversation records nothing; with the vault on they are typed encrypted records; a ledger that cannot be used leaves the conversation saving without attribution (docs/ENCOUNTERS.md). The mind still receives only what the person sends: recording changes nothing on the wire.
* **Tests**: `tests/mind-model.test.mjs`, `tests/mind-store.test.mjs`, `tests/channel-*.test.mjs`, `node scripts/e2e.mjs mind-conversation`, and the optional `scripts/mind-host-check.mjs` (a real host).
  `scripts/mind-real-host-check.mjs` (optional, not in `npm test`, T443) drives the screen against a REAL Sonalon host and body (a checked source, a scripted provider, loopback, no network): available, five receipts and her one word, a replayed message id, the same id with other words, the body gone, the host gone, the host started again on the same address and store, and a participant the host does not admit; its JSON report names the PLC commit, the Sonalon input and the hashes. The runner also accepts an independently pinned installed release for T1650.

* **Wording of the status**: a configured name reads "Connected to Ada on this computer."; the neutral default "a mind on this computer" reads "Connected to a mind on this computer."
* **Setup**: Check sits directly above its answer in the scrolling part of the dialog (assertive for a failure, scrolled into view). On a plain http page on this computer the address is prefilled, and `/host.json` names her.
* **Top bar**: the thread title and the pill are filled as for any chat; the screen's own h1 is in the page only while shown.
* **Receipts**: the highest stage is shown calmly; stages not reached are listed as "not reached yet", without alarm.

## Through a relay (T1124)

Setup begins with "How do you reach the mind?": **On this computer** (the loopback address, as before) or **Through a relay**. A relay needs an address (given by whoever runs it), a channel, an access token
and the same three ids. Where this device cannot reach a mind on itself (a phone) the first choice is off, with its sentence, and the entry can still be opened. Nothing on a relay conversation says "this computer":
the sub-line is "Reached through a relay.", the status "Connected to Ada through a relay.", the default name "a mind". The entry's own name is unchanged.

* **The token** is typed into a hidden field, returned by the setup apart from the rest, and kept in session storage for the tab (`plc.mind.relayToken.v1`, by chat id): a new session asks for it again ("Add your
  access token to connect."), a saved chat, a chat history file and a backup never hold it. In "Connection" the field is empty and an empty field keeps the saved token.
* **Check** connects to the relay for a moment, sends nothing, and says what the relay answered. It connects as the same person, so a conversation open in another tab is stopped by it (the setup says so); this tab lets go
  of its own connection while the dialog is open and takes it back on Cancel.
* **States**: available, unavailable (the mind is not connected to the relay: an answer), unreachable (no answer; reconnects with a wait that doubles), could not connect securely, opened in another tab (never
  retried; "Use it here"), no longer allowed (never retried; "Change connection"), no token. The table with the exact sentences is in docs/CHANNEL-CLIENT.md.
* **Compatibility**: a build from before the relay opens such a chat as if the relay address were a loopback host and says unreachable; nothing is lost. The fields are additions to `thread.mind`; no stored format changed.
* **Tests**: `tests/channel-relay-transport.test.mjs`, `tests/mind-relay-setup.test.mjs`, `tests/mind-relay-token.test.mjs`, `node scripts/e2e.mjs mind-relay`.

## Replies that did not come through whole, and outcomes that are not known (T1650)

* **The body says how each utterance ended** (message handoff contract, section 9): `completed`, `interrupted`, `failed` or `unavailable`. PLC shows the **delivered words exactly as delivered** (never the units joined, never an
  `intended` text, never an ellipsis) and, for any ending but `completed`, one plain sentence **under** them, from `REPLY_MARK` in `chat/mind/mind-model.mjs` (the one place for the wording; review: Brand, ui_team):
  *interrupted*: "<name> was interrupted. These are the words that came through before it stopped."; *failed*: "Something went wrong while <name> was replying. These are the words that came through.";
  *unavailable*: "<name> could not finish replying. These are the words that came through." A screen reader hears "<name> replied, and was interrupted" (or "...but it did not all come through").
  The sentences are about the connection and what was delivered, never in her voice, and an interruption is never called a failure or a completion.
* **Nothing delivered, nothing shown**: an utterance that reports no delivered words (a `failed` or `unavailable` one, or an interruption before the first word) shows nothing in her lane, as before: nothing is made up for her.
* **No format change**: the ending is the `status` PLC already stored with her words (`mind.status`); the mark is derived from it on every draw, so a reload shows it. A status this build does not know says nothing (no claim).
* **An unknown outcome** (the message was taken or not, the answer lost) is hatched and said as unknown ("Sent, but the host did not confirm. It may or may not have arrived, and an answer may be on its way. Check the
  status first. If you send it again, the host gets the same message, so it can tell it is the same one."): **Check status** asks the host about the id; **Send again** sends the SAME message id and occurrence unchanged, and the
  host answers the original outcome if it had taken it (contract section 7), so her answer is shown once. The sentence promises nothing about delivery.
* **Evidence and limits**: the unit tests (`tests/mind-reply-ending.test.mjs`) and the browser suite (`node scripts/e2e.mjs mind-conversation`) use a SCRIPTED fake host and the interrupted utterance of Sonalon's contract
  fixture F08 (delivered "The river is wide and"). The paired check in `scripts/mind-real-host-check.mjs` runs F08 with the same scripted speech reports through the pinned Sonalon host and body
  processes, then checks the delivered words, interruption mark and stored occurrence in PLC through a reload. The F03 run lets the real host accept and deliver a message, drops that response and
  automatic status answers at the browser transport, then uses the visible **Check status** action to recover the original ID without resending. It also drops a second message before the host sees it, checks that the original ID is unknown to
  the host, and verifies that **Send again** repeats the unchanged message. The JSON report records the source, runner and fixture hashes.

For an installed T440 release, unpack the pinned archive, install its dependencies
as directed in `docs/handoffs/t440/OWN-HOST.md` within the package, and run each
case separately. Set `PLC_E2E_PROFILE_ROOT` to a dedicated browser profile
directory, and set `PLC_REAL_HOST_SCRATCH` to an existing scratch directory.
Set `SONALON_NODE` when the released host and PLC use different Node versions.

```sh
node scripts/mind-real-host-check.mjs \
  --sonalon "$release_dir" --sonalon-commit "$source_commit" \
  --release-archive "$archive" --release-sha256 "$archive_sha256" \
  --release-manifest "$manifest" --release-manifest-sha256 "$manifest_sha256" \
  --case F03 --report "$report_dir/F03.json"
```

Repeat with `--case F08` and its own report. The runner checks the archive,
manifest and installed files, and uses the bundled carrier. F03 also confirms
the accessible refusal and resend controls. F08 checks the interruption's
polite announcement and reload persistence. The installed processes run a
scripted provider. Actual addressed resident evidence belongs to T443.

## A private thread with two residents (T964)

For the bounded T963 demonstration, the operator opens PLC's conversation screen
in an isolated Chromium window. The public site does not offer this private
thread. Run from this checkout with Node 22, the repository dependencies and
Playwright Chromium installed. Supply these environment variables to
`node tools/resident-thread/run.mjs` on a desktop on the host machine.

| Variable | Value |
| --- | --- |
| `PLC_THREAD_ORIGIN` | Trusted Planner HTTPS origin, without a path |
| `PLC_THREAD_ID` | Authorized private thread identifier |
| `PLC_THREAD_SESSION` | Path to the private file for the John participant |
| `PLC_THREAD_HOSTS` | Path to the availability file published by the two-host runner |

The operator must verify the origin and the three-member thread before starting.
The operator process reads only the messages endpoint of that thread. It keeps
the session and the opaque recipient cursor outside the browser. Playwright
serves the screen and styles from this checkout without opening a listening
socket. The window has no send operation or model. Close it to stop polling.
Use this only in a private workspace. The browser receives the conversation
text and displays it as plain text. This tool writes no conversation archive.

Planner threads/1 supplies authenticated speaker IDs. The T963 assignments are
`t963-john` (John), `t963-resident-a` (Theo) and `t963-resident-b` (Lucia).
An explicit reply to John's message has the author's name. Other resident
messages, including replies to each other, also carry the Unprompted label.
This classification describes the reply link only. It infers no motive.
Each row uses the T953 message ID function on the T963 occurrence source
`planner-thread:<thread>` and id `<n>:thread-message:<n>:said`.
Reconnect and reload read from the start. Polling advances only after a complete
read, bounded at twenty pages. A refusal clears the conversation and stops
message polling until Reconnect. A temporary outage keeps already received words.

The screen separately checks the runner's UTC timestamp, live PID and each
host's running state. Missing evidence, a dead process or a heartbeat ten
seconds old makes that resident unavailable. A reachable thread alone cannot
prove either resident is running. Silence alone does not indicate failure.

Run `node --test tests/resident-thread.test.mjs` and
`npm run e2e -- resident-thread` with synthetic data to check the reader and
browser without access to the private service.
