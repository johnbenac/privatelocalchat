# The room resident (T2088)

A group room's AI individual can be a Sonalon resident (the T440 own-host encounter, T2087's host-held resident) instead of a model. Opt-in by the operator's
configuration; the model agents (SmolLM2, Qwen, any `/v1/turn` provider) stay the default and are not touched. The resident is reached over the same message
handoff and channel client as the one-to-one mind conversation (`chat/channel/`, docs/MIND-CONVERSATION.md, docs/CHANNEL-CLIENT.md): the HTTP binding on this
computer, or a relay (relay-v1). Nothing here is in the page: no token, no resident id and no host address ever reach a browser (the bridge pattern of
docs/MANAGED-GUEST-RECEIVER.md). It adds no storage key, no network host to the app and no page code except the two small room controls below.

## Configuration (operator-private)

```json
{ "id": "ada-resident", "label": "Ada",
  "resident": { "individualId": "<the host-held resident id Sonalon T2087 provides>" },
  "encounter": "<the encounter id the host admits>", "participant": { "id": "<the admitted participant id the room speaks as>", "name": "Room" },
  "address": "http://127.0.0.1:PORT" }
```

Give exactly one of `address` (loopback HTTP; optional `tokenEnv` NAMES the variable holding the host's bearer, sent as `Authorization: Bearer`, never stored) or `relay: { address, channel, tokenEnv }`. `tokenEnv` NAMES the environment variable that holds the relay token; the file
never holds it. `replyWaitMs` (1 to 75 s, default 60 s) is how long to wait for her words after the host delivered the message. `parseResidentConfig` refuses anything else.
The resident id is the configured one: a reply whose speaker is another individual is never taken, and the person in the room is never her address.
The room speaks to the host as the one configured participant; the human's name goes in the words ("River: ..."). Scoped identity linkage of the human to the resident is Sonalon's
T426 half and is not claimed here.

## Two ways into a room

* **Managed room (T458 receiver, `scripts/managed-room-relay.mjs`)**: pass `agents: [{ id, label, individualId, recoverable: true, reply }]` built from `createResidentAgent(config)`.
  Her reply is posted as a public message of the room, attributed to the agent (label, and the encounter ledger's `individualId` is the configured resident id), in the audience of the
  post that asked. **Check reply** (a button under the post form, only after an unresolved outcome) posts the SAME original again: the room replays it, never schedules new model work, and
  asks the adapter about the same message id (a status query, and the unchanged message again only if the host never recorded it). One reply per cause is a store rule too, so parallel
  checks post one reply.
* **Direct private room (`scripts/private-room/`)**: `node scripts/room-resident.mjs resident.json [port]` serves a loopback `/v1/turn` endpoint of the shape the room already calls;
  put its address in the room configuration as an agent's `endpoint`. The room never redispatches a turn, so a lost answer is the room's "uncertain" and **Check last send** reports it.

## What a person sees (the sentences are Brand's to review)

| outcome | managed room | direct room |
| --- | --- | --- |
| her words, completed | public message, attributed, once | same |
| interrupted / failed / unavailable ending | her delivered words exactly, then the sentence of `REPLY_MARK` (docs/MIND-CONVERSATION.md) under them | the sentence follows her words in the same text |
| delivered, nothing said | "Posted. The agent did not reply." (silence is valid; nothing is posted) | "uncertain" (the room requires text) |
| host says no resident is running | "Posted. The agent is not running, so no reply is coming. Check the reply later." | uncertain |
| no answer | "Posted. The agent could not be reached. Check the reply to ask what became of it." | uncertain |
| not admitted | "Posted. The agent does not accept this room, so no reply is coming." | uncertain |
| outcome unknown | "Posted. Agent reply is unconfirmed." plus Check reply | uncertain |

Nothing is ever posted in her place, and humans keep talking in every case.

## Evidence and limits

* `tests/room-resident.test.mjs`: scripted fake host (tests/helpers/mind-fake-host.mjs): configured id, one message per cause, concurrent asks, a lost answer then recovery with the same id, a
  fresh adapter resending unchanged, silence, refusals, 20 parallel replays across two relay actors on one database, the loopback endpoint.
* `node scripts/e2e.mjs room-resident`: the direct room in a real browser, with a named operator, two named humans, a model agent and the resident (scripted host): one public attributed reply
  seen by both, the model path untouched, the resident unreachable and the room going on. This is plumbing; it is NOT a natural reply.
* `scripts/room-resident-real-host-check.mjs`: the same adapter against a REAL Sonalon host and body from the pinned own-host archive (scripted provider, loopback). Checked-source loopback evidence
  only; a real provider and the host-held resident behind a spatial body are T2087. Hosted and published-adapter evidence is separate and not claimed.
* The managed room's two new controls (the ending sentence and Check reply) have unit coverage of the relay and no browser test yet (no managed-room browser harness exists).
* `scripts/room-resident-real-provider-check.mjs` (opt in with `PLC_REAL_RESIDENT`): the adapter and the direct room against a Sonalon scratch host with a REAL provider (T2088). Her words are not scripted, so it checks shape, once-ness and attribution, not wording.

## Publishing a room conversation as an attributed report (T462)

PLC already had the producer for a selected report (`exportSelectedReport`, `chat/encounters/selected-report.mjs`, the T820/T1829 file) but nothing that took a
ROOM conversation: the direct room keeps every line as an encounter record in its own database (`scripts/private-room/storage.mjs`, table `events`, mode 0600,
outside the page) and the managed relay builds the same records with the resident's `individualId`. `scripts/room-report-export.mjs` closes that gap. It reads
one file and writes one file; no network, no token.

```sh
node scripts/room-report-export.mjs <transcript.json> --audience <residentParticipantId> --out <report.json>
node scripts/room-report-export.mjs --room-db <room.sqlite> --individual <residentParticipantId>=<individualId> --audience <residentParticipantId> --out <report.json>
```

* Transcript `plc-room-transcript/1`: `{ format, room, system?, participants: [{ id, label, kind: human|agent, individualId? }], messages: [{ id, speaker, at, text, audience: "room"|[ids] }] }`.
  With `--room-db` the transcript is made from the room's own records (read only). The direct room does not store the resident's `individualId`; give it with `--individual`.
* The report is `cosmoshot/selected-report/1` (the T820 wire shape, read by Sonalon's T821 `readSelectedReport` and `report-exchange.mjs`): `source = { system: plc:direct-room, encounter: enc:<room>, revision }`,
  `audience = [the resident's participant id]` (must be an agent with an `individualId`), every event with its speaker, its own message id as the occurrence id, a digest of its exact text, and a
  clock position in transcript order (the format has no wall-clock field; `at` stays in the transcript). The resident's own lines are `expression: external`, humans' `person`, a model agent's `model`.
* Omission is explicit: a line the resident could not see (a narrower audience list) is left out, counted as `outside-audience` in the file and listed with its id on stdout. A public line of
  the direct room is one seen by every admitted member, and its AI agents read the whole room, so it is `room`.
* A line with no known speaker, no label, no text, a repeated id or an unknown audience member is refused (`unattributed`, with the line number); nothing is guessed.
* The result is sealed for transfer exactly like any selected report (the T821 file exchange or the experience mailbox); sealing needs the pair grant and key, which are not held here.
* Tests: `tests/room-report-export.test.mjs`. Sonalon-reader check and evidence: `/cosmoshot/store/privatelocalchat/qualification/t462-room-report/RESULT.md`.

## Bounded late reply in a managed room (T2660)

For the disposable own-host HTTP lane, configure the managed receiver's resident agent with
`createResidentAgent(config, { continuousHost: ownHostContinuity(hostPid) })`. Both functions
come from `scripts/room-resident/resident.mjs`. On Linux, `hostPid` is the PID of the
dedicated process actually listening at the configured loopback address. The operator must
start and pin that process and endpoint together. Do not put a relay, proxy, process replacement
or in-process listener restart behind that address. Managed rooms without this option and
the direct private-room endpoint retain their existing behavior.

The 60-second default, 75-second configurable maximum and 80-second managed dispatch limit
still apply to the first wait. If delivery is confirmed but no reply is observed, **Check reply**
queries the same original for up to 900 seconds from when this adapter observed delivery.
It sends a scoped status query, never a second resident message. The room verifies its original
post and current grant before checking, and again before recording. A matching late reply carries
the original host message ID/digest, delivery states, attributed speaker, original reply ID and
occurrence digest in the room's `hostReceipt`, next to the exact words. The room records it once
under the original audience. Capture the room read receipt as well as the selected-report output
when verifying the end-to-end join.

The window is process-local. Each adapter keeps up to 256 pending originals. If they are all
still within the window, a new unresolved reply is shown as unknown. It expires without asserting what the resident
did elsewhere. Losing the adapter, the pinned listener, or continuity proof ends the check as
unknown. A scoped refusal or revocation cannot authorize a room write. No restart-safe or hosted
relay guarantee is implied.

Controlled replay: `PLC_TEST_SCRATCH=/var/lib/cosmoshot node --test tests/room-resident-late.test.mjs`
with Node 22. The test advances a controlled clock to 802 seconds, uses actual loopback HTTP with
scripted contract records, and checks 20 distinct causes through two SQLite connections and four
competing checks per cause. It also covers expiry, denied authority and loss of host continuity.
The independent real-provider witness is T2658.
