# Conversation records (encounters, participants, events)

What this is: a local record of **who said what, to whom, in which conversation, and with what standing**, kept beside the chats. It is the common record foundation for later work (audience-safe context, several agents, hosted guests); it is not any of those. The chat transcript (`chatThreads`) keeps its format and stays the thing the person reads and exports.

What it is not: hosted invitation or guest authority, rich package admission, context composition (that reads these records: `docs/CONTEXT-COMPOSER.md`), agent scheduling, or any service. Nothing here checks who a person is: a name, a preset id, a design id, a link holder or a claim in an imported file is a **label**, never a verified person.

## Where it lives

| What | Where |
|---|---|
| Records, pure rules | `chat/encounters/records.mjs` |
| What one tab changed, as a patch on the stored chats | `chat/encounters/thread-patch.mjs` |
| Events a change produces | `chat/encounters/thread-events.mjs` |
| The one locked writer of chats **and** records | `chat/encounters/thread-commit.mjs`, `chat/encounters/ledger-store.mjs` |
| The feature, the screen label and the facade | `chat/encounters/encounters.mjs` (`window.plcApp.encounters`) |
| Stored | Plain key `plc.encounters.v1` with encryption off. Per-owner vault records with encryption on (`chat/encounters/typed-store.mjs`). Both use the Web Lock `plc-encounters`. |

## Saving a conversation is one commit

Every ordinary writer (send, edit, regenerate, retry, continue, stop, branch, duplicate, rename, pin, trash, delete, import, assistant preset, canvas…) calls `saveThreads()`, which is now one commit in **one lock hold**:

1. take `plc-encounters`; read `chatThreads` and the ledger fresh; finish any interrupted earlier commit;
2. fence: a tab whose epoch is not the ledger's (Clear history happened elsewhere) writes nothing and says so;
3. apply this tab's **patch** (what it changed since it last synchronised) to the fresh stored chats: untouched chats and messages from other tabs are never overwritten; changing something another tab changed is an explicit per-chat conflict (not written, told once, retried on the next save); a chat deleted elsewhere does not come back;
4. derive the events from the fresh stored copy and the patched copy;
5. In plain mode, write the ledger **with an intent** (what is about to be written and how to undo the record changes), then `chatThreads`, then the ledger without the intent and with the records of removed chats swept. In vault mode, pass the chat and encounter changes to the typed engine for one transaction.

A tab killed between the writes leaves the intent; the next lock holder (any commit, any facade call, or the start of a tab) recovers it before anything is read: if every intended chat is stored it rolls forward, otherwise the added records are undone. An interrupted Clear history is finished (forward).

**Refusals** (nothing in any shared key is written; the open chat and what the person typed stay as they are, so a retry is possible; every one is an explicit `{ ok: false, code }`):

| Case | Code |
|---|---|
| no Web Locks | `unsupported` (there is no unlocked fallback, for saving or for Clear history) |
| another tab owns writing (read-only) / chats held for a newer version | `read-only` / `blocked` |
| the ledger is malformed or unreadable (not a recognised newer store) | `malformed` / `unreadable` |
| the ledger intent could not be written (storage full) | `records-write-failed`: the paired chat change is **not** made |
| the intent's readback is not what was written | `unknown-outcome`: chats untouched, nothing is put back over the value found |
| `chatThreads` could not be written after the intent | `threads-write-failed`: the intent is undone **only while the ledger is still exactly the text just written**, otherwise it is left for the next lock holder |
| exhausted counter | `exhausted` (rev / epoch / seq at the largest safe integer) |
| the tab's view of the two stores is not shown to be the last committed state (another tab saved moments ago and the browser has not delivered it here yet, or an interrupted save this tab cannot judge) | `stale-view` / `recovery-unproven`: nothing is written, the text stays, retry (or reload for `recovery-unproven`) |
| the coordination record cannot be read, written or computed (no IndexedDB, a full disk, no secure page) / is from a newer version / is malformed | `coordination-unavailable` / `coordination-newer` / `coordination-malformed` / `coordination-conflict` |

**Freshness is proven, not waited out** (`chat/encounters/coordination.mjs`). The Web Lock orders the tabs but a tab's localStorage view can lag another renderer's write by milliseconds, and a compare-and-set on such a read erases that write. One small durable IndexedDB record (`plc-encounters-coord`: a generation, `stable`/`open`, and SHA-256 digests of the exact text of `chatThreads` and `plc.encounters.v1`, never any payload) says what the last complete hold left. A hold decides nothing until its own view has exactly those digests (bounded wait, then a refusal); before its first write it records the end state it is about to produce (`open`); at the end its own view becomes the new `stable` state, which is the acknowledgement point. A holder that dies leaves `open`; the next holder adopts it at once when its view already is the recorded end state, and otherwise only a document that started after the record and has seen an unchanged state for a settle period may judge the half-finished state (a tab opened before it refuses and asks for a reload). With the vault on no record is kept (one encrypted writer, synchronous in-memory storage), and the plain record is removed.

With the vault on, the same rule covers every plain ledger the writer cannot use (T1640). A recognised newer ledger, a ledger it cannot read, one with fields it cannot assign to an owner, one that refers to a chat that is not there, one with an unfinished write, or a private copy left in the vault: the chats still save through the encrypted chat records, attribution is unavailable (`recording: 'newer'` or `'unconvertible'`), the plain ledger is left byte for byte as it was (never converted in part, never removed), and the person is told once per page. Conversion is tried again on every save and happens as soon as the ledger can be converted. A source that changes while it is being converted, an unconfirmed outcome, a stale view and a lost writer lease still refuse the save. Turning encryption off still refuses in these cases (it writes the encrypted records back, which needs a usable ledger), and Clear history only removes chats.

Three limits of this rule, stated so they are not found by surprise:

* **Turning encryption off is refused in every chat-only case, and the app has no control that changes that.** It writes the encrypted records back into the plain ledger, which needs a ledger it can use; the person is told in the notice ("Encryption cannot be turned off while this is so, and nothing in the app can change that yet"). The chats themselves keep saving and stay readable in the app. Fixing it needs a person-facing step that is not built (for example replacing the ledger with a converted copy, or discarding it on request).
* **A source that changed during or after conversion still refuses every save** (`legacy-source-changed`), because it is a different case: encrypted records already exist and a *different* plain ledger has appeared beside them, so neither can be chosen safely without the person. The refusal text says the plain records were kept for review. The way out today is to remove the extra plain ledger or restore the converted one (a developer step; no screen offers it), after which saving resumes at once. This is deliberate and pinned by `tests/encounters-vault-chat-only.test.mjs` ("a save that is refused for another reason is still refused").
* **A chat the old ledger describes, changed while the records were off, is reconciled by the next save of that chat, not by the conversion.** After chat-only edits to that very chat, the conversion save writes nothing for it, so a message that was removed meanwhile keeps its event marked as still in the chat until the next save that touches that chat, which corrects it. No record is lost and none is invented; the same happens when an older build edits the chats. Pinned by "the stale event is corrected by the next save of that chat" in the same test file.

In plain mode, a **recognised newer ledger** (`v` above this version) is a distinct blocked store. Chats still save under the same lock as a patch (compare and set), attribution is unavailable (`recording: 'newer'`) and the ledger is not written at all. Clear history only removes chats. An explicit transcript receive, which needs the ledger, is refused (`attribution-unavailable`).

**Stored state is validated, never repaired.** A current-format ledger whose recognised header (`v` ≥ 1, `rev`, `epoch` nonnegative safe integers), map containers (`encounters`, `participants`, `events`, `holders`) or record references (events point at an existing encounter and participant, `msgs` at an existing event, holders at a participant, positions and `seq` safe integers) are malformed is refused (`malformed`) and left byte for byte as it is; it is never normalised into an empty or reset ledger. Unknown fields of an otherwise valid ledger are kept. Counters are never normalised or wrapped.

**Recovery before use.** `encounters.prepare()` finishes an interrupted commit or Clear under the lock; the host awaits it **before** it reads `chatThreads`, then reads and calls `init()` with no await in between (`chat/core/thread-state.mjs` `loadThreads` does).

## Encrypted encounter records

The page uses the vault's live writer lease and the encounter lock together. The engine compares the exact stored header and log before writing. It commits the chat and its encounter records in the same transaction, then verifies and settles the result. Each chat encounter uses the chat's key. A standalone encounter has its own key. See [the typed vault engine](OWNED-CONVERSATION-STORE.md).

Turning encryption on first finishes any interrupted plain save and takes the encounter lock while copying the chats. The writer converts the plain ledger on enable or when opening a vault that still has a pre-vault ledger. It keeps the source until the typed commit settles and every owner payload and logical counter reads back as expected. It then removes the exact source it checked. If the page exits after the commit, the next writer can finish cleanup when the source still matches the stored projection. A newer, unreadable, or unassignable source stays in storage and chats keep saving without attribution (see the chat-only rule above); a source that changed during conversion refuses the save. The unencrypted-copy dialog handles the remaining plaintext chats and settings.

Permanent chat deletion removes the chat's owned encounter and key from the live projection. The vault's [compaction scheduler](VAULT-COMPACTION-ON-DELETE.md) removes the redundant sealed records and old key material from the log. Compaction can finish after the next unlock if the page closes during deletion.

## Schema (format 1)

`ledger { v, rev, epoch, encounters, participants, events, holders, intent? }` — unknown fields are kept.

* **Identities are derived, sources are kept.** A compound identity (thread + message + version) is a sha-256 over the canonical JSON tuple, so `("a/b","c")` and `("a","b/c")` never meet and a very long old id stays bounded. The original thread and message ids are kept untruncated in each record's `thread`/`message` fields. An ordinary thread id (letters, digits, `.`, `_`, `-`, up to 128) keeps its readable `enc:<threadId>`; any other string becomes `enc:h:<digest>`; an external encounter is always `enc:ext:<handle>` (it can never equal a local one). Reuse of a stored record for a legacy message requires the exact thread, message, version and occurrence; anything else is refused (`legacy-id-collision`).
* **Encounter** `enc:<threadId>` (or `enc:ext:<id>` for a receiver's own encounter with no local chat): `thread`, `msgs` (message id → the event the transcript shows), `lineage` (a branch's messages → the events they were copied from), `origin` (`local` | `imported` | `explicit-input`).
* **Participant** `{ id, kind: human|agent|tool|unknown, name, standing, individualId|null, holders? }`. Defaults per chat have deterministic ids `p:<thread>:person` (this device's person, unverified) and `p:<thread>:assistant`. `individualId` is an opaque string a trusted caller **supplied**; it is stored unchanged, never inferred from a name, preset or design, never proof. Equal names are different participants. Registering an explicit id again with other data is refused (`participant-conflict`).
* **Holder** `holderRef → participant`: many link holders may stand for one participant (a shared or forwarded link). The reference is an opaque label, never a secret; an unmapped holder is nobody; moving a holder is refused.
* **Event** `{ id, encounter, thread, message, version, occ:{source,id,digest}, speaker, audience, expression, modality, standing, state, outcome, content:{text,digest}|null, inTranscript, authority, observed, clock, corrects?, supersedes?, derivedFrom?, causes? }`
  * `expression`: `person | model | prepared | tool | external`. Provider roles (`user`/`assistant`) and screen labels are projections of this.
  * `content.text` is the **complete** source text for every expression (no preview, no cap, no truncation); `text: null` means the source supplied none (supplied audio) and stays null. Text derived from audio is a **separate** `derived-text` event with `derivedFrom` and an audience that cannot be wider than the original's. `inTranscript` only says whether the local chat currently shows the message.
  * `outcome` is the **original** outcome (`complete|stopped|failed|length|interrupted|received`), never rewritten; a continuation, revision, correction or retry is a new event pointing at the earlier one. `sourceOutcome` keeps a source's own word for it.
  * identity of an occurrence is `source + id + digest`: the same again is a duplicate (nothing written), the same source+id with other bytes is an explicit `occurrence-conflict`, equal text under another id is another event.
  * order: `clock {domain, position}`; one domain is ordered by position (a nonnegative safe integer, or absent to use the conversation's own order; anything else is refused `bad-clock`), several domains are offered only as receipt order and labelled so.
* **Legacy**: a message stored before the ledger knew it has no event and projects under the stable id `legacyEventId(thread, message)` (`ev:legacy:<digest>`) with no individual and no authority. If it is first rewritten, exactly that id is written down (`standing: legacy`, `observed: false`, `authority: none`, with the original text read from the stored copy in the same lock hold) and the correction points at it. Imported chats and their messages are legacy; nothing in an imported file (speaker names, roles, ids, `individualId`) is read as attribution. A branch inherits the attribution of the messages it copied.
* **Temporary chats**: never stored and never in the ledger; their records live in memory for the page's life.

## The facade (`window.plcApp.encounters`)

App-internal, for a later receiver (T429/T442/T458). `registerParticipant`, `mapHolder`, `resolveHolder`, `openEncounter`, `receive` (`transcript: true` also shows the message in the chat, stored in the same commit; a refused one never enters the transcript; a **replay** of an occurrence already held returns the original receipt with `duplicate: true` and changes neither store, decided inside the lock before any line is appended; the same occurrence with other bytes is an `occurrence-conflict` with no mutation; a distinct occurrence with equal bytes is a distinct event), `project`, `participants`, `events`, `order`, `summary`. It stores what a trusted caller supplies and checks only the rules above. It starts no service and schedules nothing.

To register a saved character as a participant, pass its saved `individualId` as
`storedCharacterId` to `registerParticipant`. The page resolves that reference in the
character store, records the same `individualId` on the agent participant, and uses
the saved display name unless the caller supplies one. An unavailable character or
a conflicting `individualId` refuses the registration. The participant keeps its own
encounter-specific ID.
The agreement between the encounter and character lines that this follows is in
[`T222-T418-IDENTITY-STORAGE-AGREEMENT.md`](T222-T418-IDENTITY-STORAGE-AGREEMENT.md).

## Limits (stated, not hidden)

* Ordinary history and legacy backups still import chats as legacy. An opt-in protected rich backup includes an allowlisted historical projection of the encounters. Restore or copy it through the same durable writer as the transcripts. The projection carries no holder mappings or live bindings.
* Another tab's new chats appear after a reload; its changes to chats this tab did not touch are never lost.
* Where Web Locks are missing, saving and Clear history are refused (`unsupported`); the chats stay readable. The host's messages for refusals (and sender/import/clear results) are the later UI pass.
* Turning encryption off writes the encrypted encounter records back into the plain ledger `plc.encounters.v1` first (T542, `withTypedRecordsOff` in `chat/encounters/encounters.mjs`): in one step under the Web Lock `plc-encounters` and the vault's writer lease, read back from the raw storage and compared with what the records hold, and only then does the rest of turning off go on. Chats deleted while the vault was on are not in the records and are never written back. It refuses, changing nothing and saying so in plain words, while a typed write is pending and cannot be settled, when the typed index cannot be read, when an unencrypted ledger already exists and differs (it is never replaced, not even by the explicit replace choice for differing items), when a newer version wrote the records, or when the page no longer holds the writer lease. If a later step of turning off fails while the encrypted copy is still confirmed to exist, the plain ledger written for the conversion is taken out again (and only the exact text that was written), so the encrypted records stay the only copy. Once the vault has been cleared, or when it cannot be told whether it still exists, the plain ledger is never taken out: it may be the only copy. A crash between the plain write and the clearing of the vault leaves both copies; the next unlock finds the equal plaintext ledger and removes it, leaving the encrypted records as they were. The plain ledger text is not kept in memory after turning off returns. The confirmation says that the records of who said what are stored unencrypted again. Only counts are reported (`host.onTypedOff`), never text or ids. The old refusal (`typed-hold`) stays for any caller that gives no conversion step.
* The real-process kill of the typed writer is **not** a suite test. `tests/helpers/vault-typed-kill-idb.mjs` (T894) kills the real Chromium renderer of a writer tab with SIGKILL at the two points of the typed commit that matter, for 20 repeats with contenders, but it needs the operating system's process table, a dedicated profile folder under `/media/Vivarium/` or `/var/lib/cosmoshot/scratch-plc-*`, and a full browser per repeat, so it runs by hand (`docs/OWNED-CONVERSATION-STORE.md`) and is not part of `npm test`. It proves the vault engine's commit, not the encounter module's own code. The suites that stand in for it are the encounter crash suite for the plain writer (`tests/encounters-crash.test.mjs`, real processes and SIGKILL) and `tests/encounters-vault-integration.test.mjs` (one interruption after P2 and a fresh session settling it).
* Evidence of attribution of real inference (a resident's words) is not provided here: the browser suites use a fixture provider, which qualifies the record pathways only.

## Conversations with a mind (T1649)

A conversation with a mind (`thread.mind`) is observed like any other, with these rules (tests/encounters-mind.test.mjs, tests/encounters-mind-vault.test.mjs, tests/encounters-mind-vault-concurrency.test.mjs):

* **Her words** are `external` expressions (standing `reported`, modality `text`) of one `agent` participant (standing `asserted`, `individualId` = the configured resident id) under her own occurrence `mind.occ` (source and id both required: a message without both is never recorded as hers), so a replayed or doubly received utterance is one event.
* **How an utterance ended:** her own status word is kept in `sourceOutcome`. `interrupted` and `unavailable` (the screen's "could not finish replying") are recorded as `interrupted`; `stopped`, `failed` and `length` as themselves; anything else (a completed utterance, an unknown word) as `received`: the ledger never says `complete` for her.
* **Identifiers equal the handoff's:** the person's party label is a holder of the person participant and her resident id a holder of hers; the participant's provenance note IS the handoff's encounter id, exactly (an id longer than the 200 a note holds, possible only in a hand-edited chat, is kept as its `sha256:` digest, which still compares). A label that already stands for another participant (for example a party label equal to the resident id) is a real conflict and is reported in the commit's refusals; the chat still saves.
* **Reconfiguring the mind** (another resident id or another encounter id) makes a NEW participant, derived from the thread and from those two ids (`mindId(threadId, mind)`): her new words are never attributed to the old one, her earlier words stay with the participant they were recorded under, and the resident id keeps resolving to her first participant (the same resident is not a conflict). A new display name alone adds nothing: the name is a label kept as first recorded.
* **A message without `mind.occ` in a mind chat** is not hers: she always gives her words an occurrence, so such an assistant message is the local model reply it was before the chat became a mind chat, and is recorded as that.

No new key, record kind or format: an older build that reads these records sees ordinary events and participants. Temporary conversations record nothing. The mind receives only what the person sends; the records change nothing on the wire.

## Local report feed approvals

The registry exposes one report text approval per feed. It stores
the selected endpoint, source and policy revision, mapped thread and
speaker, eligible receivers, and an optional secret reference. It holds
no credentials and makes no network requests. The caller must select a
receiver explicitly and verify current grant state before transfer.

In Settings, Data controls, register local receiving individuals, approve a
report feed for the current conversation, and choose it before writing the next
message. Unsent drafts for a chosen recipient stay in the browser tab. Explicitly
clearing the recipient choice returns an unsent draft to ordinary chat routing.
The composer uses the current on-device model. A completed feed reply enters
the selected recipient’s durable ledger with its exact source events. The
shared transcript and ordinary reply events carry no reply text from this
operation. Revocation stops new reads and dispatch using that approval. Reports
already admitted remain attributed historical records.

Use `withFeed(id, callback, { expectedRevision })` after transfer to
recheck the recorded approval revision and order short local admission
against revocation. Resolve secrets and fetch outside this callback.
The callback receives the feed and a scoped guard. A changed revision or
missing approval refuses before invoking the callback.

Private report feeds are unavailable while the vault is locked or active.
The unprotected registry checks a stable durable proof before authorizing
a source read. Turning encryption on retires that authority under the vault
writer claim. Turning it off may restore saved approval information, which
does not authorize secret resolution, source reads, or admission.
Approving a new source establishes authority for that one source and audience.

## Reply sequences

In a saved conversation, **Reply sequence** lets the person assign the current
model or connected provider to each chosen receiving agent. The person can
reorder the agents and choose up to three rounds. A sequence can contain up to
eight distinct agents and twelve turns. Arming it applies to the next saved
prompt in that conversation.

The scheduler runs one turn at a time. Each turn uses its assigned model and
the context allowed for that agent at dispatch. Replies are attributed in the
scoped ledger. **Reply sequence** shows the person the replies they may see.
Ordinary chat and other agents do not receive those replies. Private feed
choices use their existing single-reply action.

Pause holds pending turns, Stop pending clears them, and Cancel current asks
the active adapter to stop. An unconfirmed provider result or save pauses the
sequence without repeating the attempt. Pending turns and credentials stay in
the tab. Confirmed replies use the conversation's existing record format and
vault protections.

`chat/core/conversation-schedule.mjs` binds the plan to the actual send.
`chat/core/conversation-queue.mjs` checks a supplied allowance before dispatch.
An allowance supplier uses the occurrence ID as its idempotency key, including
when a pending check finishes during pause.
The local route uses the existing model memory policy. Hosted allowance
reservation and room acceptance belong to T458.
