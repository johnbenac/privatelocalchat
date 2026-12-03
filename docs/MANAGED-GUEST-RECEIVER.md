# Managed guest receiver (T458)

The selected T1797 room host can mount the T434 browser binding with
`mountManagedGuestRoom(main, profile)` from `chat/channel/managed-guest-ui.mjs`.
Supply `profile` from the operator's trusted receiver document. Its fields
are the exact HTTPS `receiverOrigin` and `bridgeOrigin`, the room's
`audience`, `encounter` and `resource`, and the permitted guest `actions`.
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
