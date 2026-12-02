# Identity link storage

T32's plain writer uses the shared single-key receipt scope and a feature Web
Lock. The writer checks the current format only after the scope confirms the
stored bytes. It reports success after the coordination record acknowledges
the exact result. Repeating a link for the same issuer and subject preserves
the original id and timestamp. Removing a link changes only its entry. The
last removal keeps a format-1 document with an empty list. Unknown fields
in a recognized document survive unrelated changes.

The local `user` key `plc.identityLinks.v1` holds up to eight links within
16 KiB. Each new link contains only the opaque issuer and per-app subject,
local id, link time, and handoff designation. The plain coordination
database holds a generation and digests. Both paths for erasing browser data
remove that database.

For plain writes, the caller must see an inactive, unprotected vault. The
writer takes a shared vault-writer lock, then the identity feature lock. It
checks the durable IndexedDB vault header under those locks before reading
or writing the plain document. The header check protects a tab whose local
protection marker is stale. A failed header read, active vault, changed
lifecycle epoch, or held, format-blocked or read-only key refuses the write.
Current application entry points leave the writer unwired.

## Encrypted receipts and the display mirror

The encrypted writer reserves the vault transition, enters the durable
write scope with the current session and exclusive lease, then takes the
identity feature lock. The scope checks the bound adapter, session, epoch
and lease, plus pending and running legacy jobs for the identity key.
Protected identity links use this receipt path. The optimistic app storage
writes and the generic encrypted receipt API refuse that key.

The vault verifies an exact stored read-back before projecting the receipt
value into its local mirror. Projection is synchronous and completes before
the caller receives success. When an append may have landed but its reply
was lost, the mirror stays as it was. Reopen the vault to replay the stored
state before another identity write. A repeated link after reopen reuses
the first record.

Vault enable holds its exclusive writer claim, then the existing chat
source lock and the identity feature lock. The identity lock spans the raw
snapshot through publishing the vault marker. Disable holds the same lock
order when restoring an identity value.

With the disable fence held, compare the identity mirror with durable
replay. If the control uses a separate adapter object, also check the exact
adapter bound to the session. A mismatch or unreadable replay refuses
disable. Identity link writes are sealed only by the vault key. Replay
refuses decoded identity events under any other key. If an opaque row
authenticates under the vault key despite a missing owner-key label, replay
reports damage and compaction preserves the row for recovery. Historical
owner rows whose keys were erased can still be skipped. Check for a newer identity format before staging and immediately
before the raw restore, including when the raw key is absent or already
equal. While still protected, stage the verified restoration target's
digest as the next stable coordination generation. Carry the session and
writer lease guard into the IndexedDB transaction. The exact raw document
must then read back before the vault can be detached and cleared. If
staging fails, the encrypted vault and raw copies stay as they were.

Qualification covers concurrent actions during normal storage operation.
Proof staging uses the browser's default IndexedDB durability, while the
vault adapter requests strict durability for the clear. An abrupt storage
or device failure could lose the new proof after the vault clear survives.
The next plain mutation can then remain blocked as stale until an
authority-checked recovery is available.

An encrypted writer publishes through the local mirror notification once
its receipt is confirmed. Other tabs keep their current view until they
reopen or reload. A tab with a stale protected marker may still conservatively
refuse a plain write after disable until it reloads. The receipt capability
ends when its transition callback finishes. A synchronous plain read
can still see a retained raw copy on a peer whose local marker is stale
while the durable vault header exists. Before a UI displays that data, it
must check the durable header under the same lock order as plain writes.

The public writer remains unwired. Before activating it, independently
review the encrypted path and its lock/disable races and check the verified
proof deadline at the actual write. The discovery cache and protected-backup
qualification remain subsequent T32 work.

## Private browser storage witness

Data fixture 014 (`014-v0.95.0-9c7023b`) came from the clean private build
`9c7023ba0212ab418a92862452cb2991cff81ef0` in Chromium on Boiler. Capture
used `scripts/data-snapshot.mjs capture --identity-fixture` with a local
configured fixture issuer. The capture verifies signed synthetic documents
in the browser and calls the actual link writers. It captures one link in
plain storage, then migrates it and adds a second link by encrypted receipt.
Lock, unlock and reload recover both encrypted links. The plaintext digest
and the encrypted absence of readable links are checked from the snapshots.

This is a storage compatibility witness from an unpublished build. It
does not exercise callback navigation, exchange transport, production keys
or a user-facing connection flow. Release A still needs to ship the reader
and format before any site configuration enables user writes.
