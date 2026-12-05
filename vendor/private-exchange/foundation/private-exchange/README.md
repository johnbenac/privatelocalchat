# Private resource exchange 1

T793 supplies the selected file and configured private endpoint paths for
T420. The carrier transfers only a scoped set of immutable bytes and pinned
references. Application importers select their own supported object kinds,
validate their domain formats and explicitly decide whether to keep a transfer.
The T420 report adapter validates proposed revision changes without committing
application state. T435 owns mailbox persistence, cursor reconciliation and
cross-restart service receipts.

## Exact profile

An operator binds one sender and one recipient to a private pair key and
chooses exact resource entries in the grant. `sender`, `recipient` and resource
source are identifiers in that host's selected namespace. A selected report
uses the host's mapping of the recipient to the exact report-audience handle.
For direct transfer, the independent receiving host authenticates the sender
using its own configured bearer authority and selects the grant by that
identity. Bearer authentication and the pair key are independent inputs.

The grant object supplied by the local operator has `sender`, `recipient`,
integer `epoch`, integer `expiresAt` in epoch milliseconds, boolean `active`,
`actions` with `send` or `receive`, and `resources`. Each selected resource is
`{id,kind,version,sourceSystem}`. The receiver consults its current authority
before disclosing bytes. An unavailable, expired, foreign or stale grant
cannot open an artifact. No revoked file grants can recall bytes already
opened. Offline import needs a current locally trusted grant and no shared
account. A holder with an earlier copy of the symmetric key can still decrypt
earlier packets outside the adapter. Rotate the key with scope or epoch
changes and give its new value only to the designated installations.

The compact JSON envelope is the array
`[format,nonce,ciphertext,tag]`. Format is
`cosmoshot/private-resource-exchange/1`. Cryptographic binary fields use
canonical base64url without padding. AES-256-GCM uses a 32-byte private pair
key, fresh random 12-byte nonce and a 16-byte tag. Its authenticated data is
the UTF-8 compact JSON array `[format,sender,recipient,epoch]` from the trusted
grant. The pair key authenticates a holder within that pair. An offline file
does not prove which of the two holders created it and does not carry portable
sender signatures.

The sealed UTF-8 JSON payload has
`{operationId,sender,recipient,epoch,reportEntry,entries}`. Each entry is an
exact `{id,kind,version,source,change,object,bytes,reference}` with these fields:

| Field | Meaning |
| --- | --- |
| `id,kind,version` | Exact resource ID and locally selected wire kind and version. Supported kinds are workflow, character, selected-report, memory, history and weights. |
| `source` | `{system,record,revision}` with a positive integer revision in the source domain. |
| `change` | `{kind,previous}` with `put` and null prior at revision 1, or `correct` or `tombstone` naming a prior digest at a later revision. |
| `object` | `{sha256,byteCount}` for included bytes or an explicit external reference. Tombstone uses null. |
| `bytes` | Exact included bytes as canonical base64url, or null. |
| `reference` | Previously selected canonical HTTPS location with no credential, query or fragment, or null. The carrier never resolves a location. |

IDs are 1–300 case-sensitive characters, with an alphanumeric initial
character and then alphanumerics or ` : . _ / + @ ~ - `. Digests use the
`sha256:` prefix and 64 lowercase hex characters. Entries are strictly
ID-sorted. The carrier allows 16 entries, 1 MiB total inline bytes, 2 MiB
decrypted JSON and 3 MiB sealed packet. External reference descriptors may
name larger exact byte counts. Supported receiving engines and optional
weights fetching are subsequent application operations. No resource is
executed or accepted automatically.

## File, endpoint and selected-report handoff

- Call `sealTransfer(selection, {grant,key,now})` and save its returned
  `packet` exactly or pass it to the direct client. Call
  `await openTransfer(packet, {grant,key,now})` with the receiver's current
  grant. A success is a `verified-transfer` candidate. Application state is
  unaffected. Recheck `transferStillAuthorized` immediately before a
  delayed caller-owned disclosure.
- `sendDirectTransfer(origin, packet, {bearer,signal})` posts to
  `/v1/private-resource-exchange` using the exact exchange media type and
  refuses redirects. Use an explicitly configured HTTPS origin or IPv4
  loopback for the local witness. The host wires
  `receiveDirectTransfer(request, {authorize,onVerified,now})` to its selected
  route. The read-only `authorize` callback maps the authenticated requester
  to the receiver's current `{grant,key}` and returns null on refusal.
  `onVerified` is a synchronous local transfer observation. It is not a
  durable writer. The handler rechecks scope after reading the body and after
  checking object and selected-report integrity. `transfer-verified` reports
  exact transport verification and operation ID. It omits opened bytes and
  application acceptance.
- Selected-report bytes are verified with the exact T1842 reader, including
  narrow recipient audience and source/prior identity, before the caller
  receives any opened transfer. To prepare an operation in the T420 stream,
  seal one selected-report entry and pass the encoded T420 entry bytes as
  `reportEntry`. `prepareReportTransfer(opened,state,context)` snapshots the
  exact operation through T420's reference and returns the proposed successor
  state and reference receipt. The host owns persistence and explicit
  recipient admission. A correction never substitutes newer bytes for a
  named revision. A tombstone makes the named prior artifact unavailable in
  the selected profile without erasing an unrelated local record. Outside the
  selected-report profile, corrections are explicit metadata for the app's
  evaluator and no T420 semantics are imposed on a different artifact kind.

## Reproduce

```sh
node_modules/.bin/node --test foundation/test/private-exchange.test.mjs \
  contracts/experience-exchange/1/check.mjs contracts/selected-report/1/check.mjs
```

The fixture writes and reopens a sealed offline file, then exchanges a scoped
set over a real loopback HTTP listener. It carries pinned workflow and
authored metadata examples from T783 resource profile draft.7, an exact
T1842 report, a synthetic selected memory note, and a supported-model
reference with its declared weights identity. It exercises distinct installed
sender authorization, absent or stale authority, revocation while receiving,
altered bytes, a foreign report audience, correction, withdrawal and
separated recipient decision. The fixture proves selected transfer of the
examples. There is no hosted deployment, app-specific install, streaming
weights, or durable mailbox in this acceptance.

## Package for other repositories (T820)

`node foundation/private-exchange/pack.mjs OUTDIR` builds the deterministic Node-only
archive `private-exchange-1.1.0.tar.gz`: this module and the two pinned contract
readers at their original relative paths, `index.mjs`, the browser-safe `browser.mjs` (package export `./browser`), `PACKAGE.json`, `SHA256SUMS`
and `check.mjs` (`node --test check.mjs`). 1.1.0 adds the thread adapter to `index.mjs` and `browser.mjs`: no `node:*`,
no `Buffer`, Uint8Array bytes, WebCrypto (or an injected hash) for `objectIdentity`; it exports `previewTransfer`,
`applyDecisions`, `renderThread`, `checkedFormat`, `checkThread` and `ExchangeRefusal`. Row shape
`{id, kind, ref, status, summary, options, thread|preset|resource}`; workflow and character rows compare
`local.workflows` / `local.characters` (`[{id, sha256}]`) and offer add, copy, replace and skip like chats. A copy is kept in
`/cosmoshot/store/platform/private-exchange/`; the repository rebuilds it exactly.

## Selected chats, memory and presets (T846)

`thread-adapter.mjs` selects chosen non-temporary chats (one `history` entry each, a one-chat
`plc-history/1` file) and chosen memory items and presets of a `plc-backup/1` (one `memory` entry), plus
exact workflow and plain-character bytes. A newer or foreign format is refused whole, as PLC does.
`previewTransfer` compares a verified transfer with local state; `applyDecisions` returns new state only
when every row has an explicit add, skip, copy or replace. It is pure: PLC owns the writes and the real
rendering. The sealed packet is the artifact for file, direct endpoint (`direct.mjs`) and the peer path
(`peer-resource`). Check: `node --test foundation/test/thread-adapter.test.mjs`.
