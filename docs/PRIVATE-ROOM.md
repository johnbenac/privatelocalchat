# Private room on a direct connection

The room runs beside the static app. One operator controls its invitations,
durable room log and selected T798 inference endpoints. A participant needs a
holder key and a signed invitation from that operator. The same label can
belong to separate independently admitted people.

## Start the room

Use Node 22.22 or later. Point `PLC_ROOM_PLATFORM` at a Platform checkout with
`ws` installed and the contract modules from commit
`3a703a0cccc4fb06e0aefe52c032311a7d5cad73`. Startup checks the module digests
before loading them. The browser uses the pinned T787 configured endpoint
validator and carrier. The host uses the pinned T792 session and invitation
verifier.

Start one T798 service per selected agent using
[Private conversation host](PRIVATE-CONVERSATION-HOST.md). Create a JSON
configuration in an operator-private directory and give it to the room script.

```json
{
  "database": "/path/to/private/room.sqlite",
  "room": "known-room",
  "pagePort": 18182,
  "carrierPort": 18183,
  "agents": [
    {
      "id": "observer",
      "label": "Observer",
      "endpoint": "http://127.0.0.1:18172/v1/turn",
      "instructions": "Give a brief observation."
    },
    {
      "id": "summarizer",
      "label": "Summarizer",
      "endpoint": "http://127.0.0.1:18173/v1/turn",
      "instructions": "Give a brief summary."
    }
  ]
}
```

```sh
PLC_ROOM_PLATFORM=/path/to/platform node scripts/private-room.mjs /path/to/private/room.json
```

Open the printed page address and share its holder key with the room operator.
In the room terminal, the operator can create a holder-bound invitation with
`invite HOLDER OUTPUT NAME`. Send the content of OUTPUT to the intended
participant through a private channel. OUTPUT is written only if absent, with
owner-only access. Paste the invitation into its recipient's page to join.
The holder key and invitation stay in the current page. Reloading the page
loses its holder key and requires a new invitation.

Use the same configured page and carrier ports when restarting the host so
open pages can reconnect. This selected profile listens on literal loopback.
Two local browser profiles can open it directly. For a remote participant,
the operator would need to arrange a trusted private transport for both
loopback ports. The qualification covers direct loopback.

A signed invitation joins the room audience only after its holder proves it.
Each human chooses the room audience, a specific other participant or their
own view. A named agent receives only recent events visible to the entire
selected audience. Its reply has its own contributor ID and the same audience.
The room keeps a durable log of PLC encounter records and shows the recent authorized window. To
recover an uncertain send, reconnect or select **Check last send**. The host
reports its original recorded outcome. An absent original can be explicitly
resent with the same ID. A recorded uncertain agent execution is never
automatically retried.

**Leave** closes the link. **Reconnect** proves the same invitation against
a fresh challenge and restores the same participant ID. The operator can run
`revoke PARTICIPANT_ID` to cut off the link and prevent subsequent access.
The database stores the issuer signing key, token digests and private room
records. Keep the database and its SQLite sidecar files in the private
operator directory.

## Qualify the selected profile

Run `node --test tests/private-room-store.test.mjs` for 20 actual process
kills after durable pending writes and subsequent original-ID recovery.
Run the two-browser real-compute proof with Node 22.22, Playwright Chromium,
an operator-pinned CPU model binary and its verified GGUF.

```sh
PLC_ROOM_PLATFORM=/path/to/platform \
PLC_ROOM_INFERENCE=/path/to/llama-server \
PLC_ROOM_MODEL=/path/to/model.gguf \
node scripts/private-room/qualify.mjs
```

This proof uses isolated Chromium profiles, two selected T798 executors,
20 concurrent participant rounds, audience isolation, reconnect, original-ID
recovery and conflicting replay, revocation with an in-flight result, and
durable host reopen. It also checks that failed duplicate binds leave the
active host running and concurrent ownership claims leave one current host.
Both executors select the same
pinned CPU model with separately configured agent identities and instructions.
Set `PLC_ROOM_TEST_SCRATCH` and `PLC_ROOM_TEST_PROFILES` for a different
operator-controlled test directory and dedicated browser-profile directory.
