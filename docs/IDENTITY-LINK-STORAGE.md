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

The plain writer requires an explicitly unprotected and inactive vault. A
locked vault still counts as protected. Activation, a changed lifecycle
epoch, and held, format-blocked, or read-only data refuse plain writes.
Current application entry points leave the writer unwired.

## Encrypted receipt and display mirror design

1. Enter the durable vault write scope with the current session and its
   exclusive writer lease, then take the feature lock. Use the existing
   exact-read and append receipt. Check the same session, adapter, epoch and
   lease during the operation. Exclude vault-disable and link writes from
   overlapping their authoritative phases, so disable can take a stable
   snapshot.
2. After exact read-back succeeds, synchronously publish the receipt value
   to the local mirror before returning a successful result. The projection
   must bind the receipt to the same key, session and authoritative read-back.
   It must also check for pending **and running** queued legacy writes for
   that key. Protect the key from another optimistic writer while this receipt
   path owns it. The existing `adopt()` method uses live session memory and
   can skip a dirty key silently. The new projection uses the durable
   receipt value and reports failure explicitly. An uncertain receipt leaves
   the mirror unchanged and triggers a fenced read-back before another
   successful transition or mutation.
3. Before disable restores its snapshot or clears the vault, compare the
   mirror's identity document to fresh persisted data under the disable
   fence. Require exact equality, including when a key is absent. A mismatch
   refuses disable, leaving the protected marker and vault intact. Keep
   existing checks for verified plaintext copies and newer or held values.
4. Review the receipt and disable paths together. Exercise append success
   with a lost reply, queued and running competing writes, lock or detach
   during append, interrupted disable, reload after a confirmed link, and
   the empty document after the last unlink. Check the protected backup and
   chat-history exports omit identity links. Capture genuine plain and
   encrypted data snapshots before enabling the user-facing writer.

The discovery cache, vault writes, protected-backup qualification and real
browser snapshot remain subsequent T32 work.
