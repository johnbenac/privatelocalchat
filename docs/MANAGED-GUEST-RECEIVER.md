# Managed guest receiver (T458)

The selected T1797 room host can mount the T434 browser binding with
`mountManagedGuestRoom(main, profile)` from `chat/channel/managed-guest-ui.mjs`.
Supply `profile` from the operator's trusted receiver document. Its fields
are the exact HTTPS `receiverOrigin` and `bridgeOrigin`, the room's
`audience`, `encounter` and `resource`, and the permitted guest `actions`.
For native T1797/T1802 progress, set `wireProfileId` to the exact selected
profile ID (the disposable cell uses `plc:t1797-fixture`). The receiver derives
the expected native UUID from the original operation, request fingerprint,
admitted participant and grant epoch. It rejects mismatched native results.
The guest page is scoped to that one room. It can mount without loading the
ordinary chat, vault, identity SDK or unrelated library.

Serve the receiver page with `Referrer-Policy: no-referrer` and
`Cache-Control: no-store`. Mount it before loading optional resources or
analytics. The mount consumes the invitation from `#invite=…` and removes
the fragment before the join request. The bearer is transferable, and another
holder joins as the same guest identity. The session is opaque and held only
in the receiver instance. A reload needs a new explicit join.

The receiver posts to the selected bridge. An unknown delivery leaves the
original operation selected for inspection. **Check delivery** revalidates
access and opens the stream for that same operation. It never sends the
message again. A new subscription replaces the previous one. Leaving the
room or losing access stops the receiver and clears its displayed contents.
The original wait and stream state live in memory.

The transport is compatible with the T434 managed guest handoff at Platform
`9aefda855b3e0deda5f0e32acbfe226f0c6cbd54`. A private SQLite fixture using
separate loopback TLS receiver and bridge origins exercises this binding. The
hosted profile, actual resident delivery and joint host and guest acceptance
come from the selected T1797 cell and T458 receiving work.

Generate the selected receiver document with Node 22:

```sh
node scripts/managed-guest-page.mjs /path/to/selected-profile.json > private-room.html
```

Serve it only at its configured receiver origin. Serve the two browser modules
from `/chat/channel/` at that origin, or pass the release module path as a
third argument. The profile contains routing and action scope only. Keep the
invite and other private handoff fields separate. The generator emits only
the selected public profile fields and restricts connections to the bridge.

## Host and guest state

`createManagedRoomHost(profile, { hostOrigin, authorize })` takes a transient
recognition callback from the selected host authority. Mount the controls with
`mountManagedRoomHost(root, host, { existing })`. The host uses the issuer
proof for the configured bridge Origin and the named synthetic or deployed
sponsor from its operating profile. The controls issue, replace, revoke, end,
and request linked invitations. These are grant state changes. The visible
host list reports access granted or ended for exact participant identifiers.
It makes no claim about who is online. The receiver lists its own guest
session and the resident's observed receipt or context-exposure state.

The selected hosted adapter can report the durable managed operation
separately from native accepted, delivered and exposed states. A terminal
sponsor result does not establish native exposure. The browser displays only
public replies bearing the one matching original cause in the selected
encounter. Replies are deduplicated by occurrence ID as the operator reopens
the stream.

## Shared-room grants

The room receiver uses its own managed grant resource and actions. A resident
invitation opens the resident link. A separately issued room invitation opens
`/guest` and uses room join, read, post, and attachment read. The hosted
receiver must serve the room UI and `/v1/plc-room` at the exact selected HTTPS
receiver origin. The bridge stays on its selected origin.

`scripts/managed-room-receiver.mjs` supplies the Fetch handler for the
selected listener. Configure the three scope fields, a disposable private CA,
a dedicated SQLite path, an optional host-page handler, and the room's
explicitly selected agents. Each agent supplies an ID, display label, and
an asynchronous reply function. For a sponsored agent supply a reservation
function that accepts the durable causal event ID and the selected agent ID.
A reservation refusal or uncertain result prevents model dispatch. The
operator supplies the real reservation service for any sponsored agent.
The receiver never picks a fallback model
or sends work to an unselected model. The optional resident profile can be
served at `/resident`.

The relay asks Platform's room checker for the current grant on every
operation and rechecks it after awaiting any agent reply. Presence is based on
recent room activity with a still-current grant. A message retains the exact
audience and grant epochs observed at posting. Attachments and causal agent
replies inherit that audience. A replacement grant receives new messages
after joining. An original post ID within a grant epoch is durable and
retryable. Retrying the same original never schedules additional model work.
A relay restart during model generation can leave a recorded human turn
without an agent reply.

Give this operator-only service a private database directory. T418-attributed room messages
and attachments are stored in this database in readable form. Presence
sessions live only in memory for the active room window. Shut the listener
before removing the disposable fixture database or its certificate directory.
