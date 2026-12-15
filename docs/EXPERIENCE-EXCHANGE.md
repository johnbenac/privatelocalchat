# Selected experience exchange

An operator can run PLC with a local bridge to one qualified T435 mailbox.
The bridge keeps the recipient grant in the Node process. The browser receives
the selected scope and exact report bytes through its own loopback origin.

Build PLC and run the operator bridge with Node 22.

```sh
node scripts/experience-exchange-serve.mjs DIST PRIVATE_CONFIG PORT
```

The private configuration contains `origin`, `bearerFile` and `scope`. The
scope has `stream`, `publisher`, `recipient`, `epoch` and `sourceSystem`.
Give both private files mode 0600 and keep them outside the served directory.
For a private HTTPS operator, configure Node's trusted CA for that operator.
The browser uses the printed literal loopback URL. The bridge exposes recipient
operations only and uses neither browser cookies nor browser credentials.

Open a saved conversation with an admitted named agent. Under Settings and
Data, choose **Receive selected reports**, select the agent and attach the
operator mailbox. The scope is shown before preview, and each mailbox scope binds to one local conversation and agent. Preview verifies one
report and changes no decision. Accept, refuse, or acknowledge withdrawal
explicitly. The receiving conversation writer stores the local operation and
its current report projection before native admission and checkpoint.
After a lost acknowledgement or restart, reattach the same scope and retry
the pending decision. The writer verifies the original receipt and uses the
existing local operation. If the service is ahead of the saved local cursor and
there is no matching pending effect, the app holds the exchange for review.
A scoped snapshot cannot create local history or move the cursor by itself.
Keep the earlier receiving profile or use a newly provisioned scope.

Accepted reports are private to the chosen receiving individual. They never
enter the shared transcript. The optional private question uses the loaded
on-device model, with current source and recipient checks before and after
generation. It composes only permitted report text using the T429 audience
and derivation rules. Corrected or withdrawn content cannot become a current
source. The answer is shown in the private dialog. Disconnecting, changing the
conversation, or locking the vault ends the tab's approval. Ordinary chat
remains available when exchange is disabled or unreachable.

Conversation deletion removes the owned report data. A portable backup
does not transfer this private connection, its effects or its authority.
The service's receipt confirms its stored decision. It does not attest what
a model inferred.

## Reports from a sealed file or a private endpoint

The operator can also hand the person a selected report without any mailbox
service. The carrier is Platform's `private-exchange` 1.0.0 (a read-only copy in
`vendor/private-exchange`, Node only, pinned in `vendor.lock.json`). It seals
one scoped set of reports with a pair key that only the sender and this
operator hold, so a relay, mail system or file host that carries the bytes
cannot read them. The key and the grant stay in the Node process; the page
never sees them.

Add a `transfer` block to the private configuration (same rules: mode 0600,
outside the served directory):

```json
{ "transfer": { "grantFile": "grant.json", "keyFile": "pair.key",
  "bearerFile": "bearer", "receive": { "host": "127.0.0.1", "port": 18172 } } }
```

`grant.json` is the recipient's grant (`sender`, `recipient`, `epoch`,
`expiresAt`, `active`, `actions`, `resources`); `pair.key` is the 32-byte key as
base64url; `bearer` is the credential a sender must present at the endpoint.
`receive` is optional: without it only files are accepted. The three files are
read again on every use, so revoking the grant or changing the key takes effect
at once and removes whatever was held. Several resources in one grant are fine
as long as the selected reports name one source system.

In Settings > Data choose **Receive a private report file**, select the named
agent, then **Import a sealed report file** or wait for a report to arrive at
the endpoint. **Preview next report** shows one undecided report. Accept,
refuse or acknowledge a withdrawal; nothing is decided for the person, and
other kinds of resource in a transfer are listed as not reports and ignored.
A decision is one local write that stores the operation and the report
together, idempotent by operation id, with the same correction and withdrawal
rules as the mailbox (a correction must continue the held revision and its
digest). A repeated operation id with different bytes is refused. Accepted
reports are private to the chosen agent, never enter the shared transcript and
can be asked about with the on-device model exactly like mailbox reports. A
backup does not carry this connection or its authority.

Every refusal of a file or endpoint transfer looks the same to the page (wrong
key, wrong recipient, old epoch, expiry, tampering), so a failed attempt tells
nobody which input was wrong. The sealed carrier proves only that a holder of
the pair key made it; it does not say which of the two holders did.

Files: `scripts/private-transfer-bridge.mjs`, `chat/encounters/private-transfer-{browser,receiver,session,store}.mjs`.
Tests: `tests/private-transfer-*.test.mjs`, `node scripts/e2e.mjs private-transfer`.

## Character packages from a chosen peer

The operator receives a package with Platform's peer receive command
(`foundation/peer-resource/cli.py`, Python, run on this host) and it is
published into a store directory. Name the directory in the private
configuration:

```json
{ "peerIntake": { "storeDir": "peer-store" } }
```

The bridge (`scripts/peer-intake-bridge.mjs`) only reads that store: complete
`.ready` entries, re-hashed against their receipt before they are listed or
handed over, with the peer's name taken from the operator's own sidecar and
never from the offer. In Saved characters choose **Add from a chosen peer…**,
then **Review** on one offer. It opens the same review as a chosen file (source
kind `peer`, provenance only); nothing is saved until the person presses Save,
and a tampered, missing or oversized offer changes nothing. The route has no
TLS: carry private packages inside a sealed private-exchange packet or on a
private network. A person with no operator host gets no peer intake from this
route.

Files: `scripts/peer-intake-bridge.mjs`, `chat/characters/peer-offers.mjs`.
Tests: `tests/peer-intake-bridge.test.mjs`, `tests/peer-offers.test.mjs`, `node scripts/e2e.mjs peer-intake`.
The suite also runs against a store written by the real receive command:
`PLC_PEER_LIVE_STORE=<store> PLC_PEER_LIVE_SHA256=<package sha256> node tests/e2e/peer-intake.e2e.mjs`.

## Selected chats, memory and presets: the review step (T846)

`chat/encounters/thread-exchange-review.mjs` is the page side of Platform's selected-thread adapter. It
takes the adapter by injection (the pinned `private-exchange` package, once Platform publishes it with
the adapter; PLC does not copy foundation files), shows one row per received chat, memory item or preset,
and writes nothing until every row has a decision (add, skip, copy, replace). A replace is confirmed once
more, a newer format is refused whole, a store held read-only by a newer version is never written, and a
second apply changes nothing. Writes go through PLC's own writers (`normalizeThread` keeps unknown
fields). Tests: `tests/thread-exchange-review.test.mjs` against a double of the documented contract
(`tests/helpers/thread-adapter-double.mjs`) and against the real pinned browser entry
(`tests/thread-exchange-real-adapter.test.mjs`).

How it reaches the person: Settings > Transfer chats and backups has **Send chosen chats and items** and
**Receive chosen chats and items** (`chat/encounters/thread-exchange-ui.mjs`; no new events, window globals
or storage keys). The page uses `vendor/private-exchange/browser.mjs` (pinned 1.1.0; the build ships only
that entry and `thread-core.mjs`). Sealing and opening stay in the operator process: the bridge
(`scripts/private-transfer-bridge.mjs`) has `prepare` (the person's choice in, a sealed file out, under the
operator's grant, so only what the grant covers can leave) and lists `history`, `memory`, `workflow` and
`character` entries as `exchange` items that `read` serves as bytes, never as reports. The page re-checks
each digest. Writers: chats through the page's thread list and save, memory through `assistant.addMemory`,
presets through `assistant.restorePresets`. This version keeps no store for workflows: PLC has no workflow
format or consumer, so those rows are shown and can only be skipped, with that said in the row (T2134 names
what is missing: a published workflow resource format and what PLC does with one).

Plain characters (T2134): a saved character travels as its exact package text (the character store's
`bundleTextFromSource`), under the id `plc-character:<first 16 hex of its sha256>`, which the operator's
grant must name. A received character row offers only **Review it** or **Skip it** (a package already held,
by digest, can only be skipped): characters have no shared identity, so the same package twice is two
characters and is never merged, copied over or replaced. Applying saves nothing: it queues the text, and a
button opens the ordinary character review (`characters.reviewText`), where Save is the decision and where a
newer or foreign package is refused whole. No store or storage key is added.

Private endpoint (T2134): the bridge already received packets at the configured endpoint
(`transfer.receive`). **Check the private endpoint** in the receive dialog lists what waited there and runs
it through the same row review; the operation is discarded once applied. Sending: with
`transfer: { send: { origin, bearerFile } }` in the private configuration (origin is https, or loopback
http; the bearer file is read again on every use), the send dialog offers **Send to the private endpoint**.
The operator process seals under the grant and POSTs to the package's `/v1/private-resource-exchange`; the
page never names an address or holds a credential, and every failure answers `send-failed`.
Tests: `tests/character-exchange.test.mjs`, browser `node scripts/e2e.mjs character-exchange`;
`tests/thread-exchange-bridge.test.mjs`, browser `node scripts/e2e.mjs thread-exchange`.
