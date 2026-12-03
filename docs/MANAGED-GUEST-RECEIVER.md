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
