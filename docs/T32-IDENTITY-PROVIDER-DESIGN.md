# T32 design: connecting PLC optionally to an identity provider the person chooses

Status: design only (T32 step 0, 2026-12-01). No code was written for this document and nothing is landed. It reads the published
inputs, says what PLC can vendor today, fixes the flow, the storage, the tests and the order of work, and lists what only John can decide.
Every claim carries a file or card reference; a claim without one is marked *(inference)*.

**Publication update, 2026-12-01.** Platform published both packages as
`0.1.0-draft.1` and supplied the pinned issuer roots (T32, mail
`1796150093546-f97fea`). PLC verified the two forge archives against the
board pins, checked every file against its forge manifest, and took the
exact copies under `vendor/identity/`. See `vendor.lock.json` for both
archive and tree digests. The publication findings below record step 0.

Both package entries load in Node from the pinned source. For browser
integration, the verifier's Noble dependencies use bare `@noble/*` imports
between packages. The browser entry will need those specifiers resolved to
the verified release-local files. Choose that wiring in step 3 while
preserving the published bytes.

Inputs read: board cards T32, T1605, T1607, T1621 (all three predecessors are `done`); `/cosmoshot/store/platform/t7-proposal/PROPOSAL.md`
(lines 103, 161, 241, 253, 275, 340-351, 405-424 for PLC); Platform's `contracts/issuer/0.1.0-draft.1` (origin/main `e338e8e`:
`CONTRACT.md`, `DECISIONS.md`, `PIN.md`, `issuer.mjs`, `vendor.mjs`, `profile/`), `contracts/identity-client/0.1.0-draft.1`,
`foundation/issuer/{client,handoff,keys,core}.mjs` (origin/main `00fe2ed`), the live issuer `https://account.aiofourown.com`;
`/cosmoshot/tools/docs/VENDORING.md`; this repository's `docs/DATA-COMPATIBILITY.md`, `docs/APP-CONFIG.md`, `docs/ARCHITECTURE.md`,
`chat/vault/key-classes.mjs`, `chat/vault/vault-store.mjs`, `scripts/service-worker.js`, `tests/offline-precache.test.mjs`,
`scripts/network-inventory.mjs`, `tests/neutrality.test.mjs`, `scripts/public-site.mjs`; the earlier analysis
`/var/lib/cosmoshot/plc-t7-research/DRAFT-REPLY*.md`.

## 0. Summary

1. **Nothing PLC needs is published as a forge package yet.** The forge lists only `connection-registry 1.0.0` and
   `resource-profiles-validator 0.1.0-draft.7` for Platform (`GET /api/v1/packages/platform`, checked 2026-12-01). The verifier
   (T1607) is a *pinned folder* at Platform commit `e338e8e`, and the browser client (`client.mjs`) is part of the issuer core,
   served by the issuer at `/client.mjs` and not published at all. T1607's own Done-when says "published at a pinned commit **and as a
   versioned package**"; the second half is not true yet. PLC cannot pin a vendor lock without a package (VENDORING.md rule 4, 7).
   **One message to Platform** (section 1.4) asks for two packages. Everything that does not need them can start meanwhile.
2. **The cryptography runs in any current browser without WebCrypto Ed25519.** The verifier is pure code over vendored `@noble`
   libraries (Ed25519 and ML-DSA-65 included; section 1.2). It has never run in a browser (CONTRACT.md header). PLC's browser run is
   therefore the first, and the hostile-response tests (section 5) are real evidence for Platform too.
3. **The link record is an ordinary classified `user` key, `plc.identityLinks.v1`**, written through `appLocal`: inside the vault when
   the vault is on, never in the header, never a key wrap, never in chat-history files, not in the protected backup (section 3).
4. **The trust list is operator configuration, empty in neutral builds**, carried by the private site repository's `site-config.json`
   (the route `modelSourcePosture` already uses), so no issuer name or root key is in shipped code (section 2.1).
5. **Order of work (section 7):** vendoring and configuration first, then the pure flow module, then storage (two-release staging
   comes free: neutral builds have no Connect row), then the Settings row, then the return page, then real browsers. The vault path
   gets an independent adversarial review before it lands.

## 1. Vendoring

### 1.1 What is published, exactly

| Item | Where | Published how | Vendorable today? |
|---|---|---|---|
| Issuer security contract and verifier (`issuer.mjs`, `profile/`, `CONTRACT.md`) | `platform/contracts/issuer/0.1.0-draft.1`, origin/main `e338e8e` | a pinned folder; `PIN.md` lists six hashes; **no forge package** | No: no package file, so no `package.sha256` for `vendor.lock.json` |
| Crypto profile draft.3 (inside the verifier as `profile/`, unmodified) | `profile/VENDORED.json`, source commit `88ceaaf2553d4c96a6984627adb8d66e43c4eb9d` | vendored into the verifier | with the verifier |
| Browser client (beginHandoff, finishHandoff, state and PKCE verifier handling) | `platform/foundation/issuer/client.mjs`, 151 lines; `GET https://account.aiofourown.com/client.mjs` | not published; its contract is `contracts/identity-client/0.1.0-draft.1` (stub + contract data only) | No (and run-time fetching is forbidden: VENDORING.md rule 7) |
| Connection registry (T881) | forge `platform/connection-registry 1.0.0` | generic package | Yes, but **not needed for T32's Done-when** (section 8, question 3) |

The verifier's own guard: `node vendor.mjs check` proves `profile/` equals `VENDORED.json` (vendor.mjs lines 1-3). A consumer vendors
`issuer.mjs`, `profile/` and `CONTRACT.md` only (CONTRACT.md section 14, PIN.md last line).

### 1.2 Does it run in browsers? What it needs

* **No WebCrypto signature call.** `issuer.mjs` imports `./profile/profile.mjs` and `@noble/hashes` (lines 5-7) and verifies with
  `P.verifyEd25519`; the closure (measured) is 26 files, 683,108 bytes: `@noble/ciphers`, `@noble/curves` (Ed25519), `@noble/hashes`,
  `@noble/post-quantum` 0.7.1 (MIT, ML-DSA-65 and the X-Wing hybrid), the profile and `issuer.mjs`. So Safari 27, Firefox and Chromium
  need no Ed25519 or ML-DSA support from the browser. Profile INVENTORY.md lists WebCrypto Ed25519 only for other contracts.
* **Platform features it needs:** `String.prototype.isWellFormed` (Chrome 111, Firefox 119, Safari 16.4; CONTRACT.md section 14). It uses no
  clock, no randomness, no network, no storage: the caller passes `now`.
* **The one vetted library per environment** is the vendored `@noble` set (N6 / T1602; `profile/vendor-manifest.json`). It is pinned and vendorable
  as the verifier's own subtree.
* **Stated as unproven:** "no run in a browser, a Worker or Node 20" (CONTRACT.md header). Speed of ML-DSA-65 verification in pure JS on a
  phone is *not measured* (inference: tens of milliseconds, not verified); T32 measures it on the real iPhone (section 7, step 9).
* **Size in the app:** 683 KB as shipped modules. They are loaded only after the person presses Connect (dynamic import), but the offline rule
  still applies: `tests/offline-precache.test.mjs` fails if a shipped file is left out of the saved list, so the closure joins the saved copy
  (about 0.7 MB). Whether it should instead be listed as on-demand (like `chat/vendor/voice/`) is question 4 in section 8.

### 1.3 The identity-client contract versus what the live issuer does

The contract text calls `subject` and `assertion` "opaque" and lists them as *target* fields (identity-client CONTRACT.md section 5, gaps G1-G6). The live
issuer already does it: `handoff.mjs` `exchangeAuthorizationCode` returns `{version, subject, assertion: JSON.stringify(signed record), clientId,
audience: client.id, scopes, expiresAt}` and a token only when the client's scopes include a service scope (handoff.mjs lines 69-87);
`client.mjs` hands the page `{version, subject, clientId, expiresAt, assertion}` and never a token or account id (client.mjs line 4, 85).
Checked on the live host: `GET /.well-known/cosmoshot-issuer` (5,114 bytes, `Access-Control-Allow-Origin: *`, `Cache-Control: public, max-age=300`),
`GET /identity/keys` (4,950 bytes, same headers), `OPTIONS /identity/exchange` from `https://privatelocal.chat` answers 204 with the exact origin
allowed (2026-12-01). The discovery document names `authorization` (`/`), `token` (`/identity/exchange`), `keys`, `service`; its `expires` is 30 days
after `created`; root key `kid` is `issuer-20261201-1` (Ed25519 + ML-DSA-65, L1), the assertion signing key is `assert-1` (S1, Ed25519).
The PLC client rows exist and are provisional: `plc` (redirect `https://privatelocal.chat/connect/return`) and `plc-dev`
(`https://dev.privatelocal.chat/connect/return`), scope recognise only, revision 1 (T32 note, 2026-12-01 08:50). The assertion audience is the client id.

### 1.4 The one message to Platform (to be sent by the primary session, recorded on T32)

> PLC needs two forge packages to vendor, because VENDORING.md rule 4 and 7 allow no unpinned or run-time-fetched code:
> (1) **`issuer-verifier`**: `contracts/issuer/0.1.0-draft.1` (exactly `issuer.mjs`, `profile/`, `CONTRACT.md`, LICENSE and notices of the `@noble` libraries
> beside them), version `0.1.0-draft.1`, published with `forge_package.py` so a lock can carry `package.sha256`; (2) **`issuer-client`**: `foundation/issuer/client.mjs`
> (beginHandoff, continueHandoff, finishHandoff; as served at `/client.mjs`), same treatment, with the contract it implements named in its manifest.
> Also needed: the issuer root public keys (`kid`, `ed25519`, `mldsa65`) for `https://account.aiofourown.com` in a published, signed or hash-pinned form (not just "fetch `/.well-known`", because no trust on first use),
> and how a root rotation is announced. If (2) is not wanted as a package, say so and PLC writes its own thin client against the contract; PLC then needs the exact
> authorization query names (`client_id`, `redirect_uri`, `code_challenge`, `state`, `scope`: read from client.mjs; `code_challenge_method` is not sent: please confirm).

Until both exist, T32 steps 2-5 proceed against a **local copy under `work/`** (not committed to the app tree); the vendor step (step 1) waits.

## 2. The flow

### 2.1 Configuration: the trust list

* **Where it lives:** the site layer's `site-config.json` (private repository `privatelocalchat-site`) gets one new key, `identityProviders`, a list of
  `{id, label, issuer, clientId, rootKeys: [{kid, ed25519, mldsa65}], endpoints?}`. `scripts/public-site.mjs` `CONFIG_KEYS` and `clientConfig` forward it into the page
  as part of `window.SITE_CONFIG` exactly as `modelSourcePosture` is forwarded today (public-site.mjs lines 25, 51, 75). A neutral copy (`TARGET=app|runkit`, no site
  directory) has no such key and the list is empty. The shape matches the verifier's trust list (CONTRACT.md section 3; DECISIONS.md 1, 2): `{issuers: {<id>: {rootKeys}}}`
  is built by the app from this list.
* **The client id is configuration too**, one per provider entry (`plc` on privatelocal.chat, `plc-dev` on dev). It is never guessed from `location.origin`
  alone: the dev and production site builds each name theirs in their own `site-config.json`. A copy served from any other origin has no entry and shows no row.
* **No name in shipped code:** `tests/neutrality.test.mjs` (the delivery scan with the pinned rules) must stay green for `app` and `runkit`; the network inventory
  (`scripts/network-inventory.mjs`, ROOTS include `chat` and `runtime`) must not gain a host. The issuer origin is data from configuration, so it never appears in
  scanned source. A unit test builds both neutral targets and greps for `account.aiofourown.com` and `aiofourown` in everything shipped (section 5, N1).
* **Why not `app-config.json`:** its `modelSources` default names our CDN and a `config/app-config.json` replaces the list whole (APP-CONFIG.md). A trust list must
  default to empty and be set only by an operator that wants it. `site-config.json` already has that "absent means nothing" behaviour.

### 2.2 The row

Settings > **Connections**, one row: "Connect an identity provider" (label "Connect an identity provider", the provider's `label` shown as data). It is a new settings
entry in `chat/shell/registry.mjs` (area `settings`, data-driven, line 17) with its page in `chat/connections/connections-page.mjs`. It is **absent when the
list is empty** (neutral builds, dev without a list), **never on the unlock screen and never in the first-run path** (PROPOSAL.md line 241), reached only through
`window.plcApp` (ARCHITECTURE.md, no hidden-button clicks). It never says "customer" (platform note 2026-11-30: recognition of a *user*; "user" only descriptively);
the provider name and the per-application id are data.

### 2.3 Connect (the person presses it; nothing is contacted before)

1. The app builds the handoff `config` from the chosen entry: `{identityOrigin, serviceOrigin, redirectUri: <origin>/connect/return, clientId, audience: clientId, scopes: ['recognise']}`.
   `serviceOrigin` is required by the client's `selectedClient` (client.mjs); the discovery document supplies `service`; the list carries it so nothing is fetched first.
2. `beginHandoff` creates a 43-character state and PKCE verifier (`crypto.getRandomValues`, S256 via `crypto.subtle.digest`) and stores the flow under
   `cosmoshot.identity.flow.<state>` in `sessionStorage` (client.mjs), then `location.assign` to the issuer's authorization page. **That key is outside
   `appSession`.** The vendored `client.mjs` writes `sessionStorage` directly (lines 35 and 63) and takes no storage adapter, and the vendor rule forbids editing it. So the
   key family `cosmoshot.identity.flow.*` is classified as a `plain` session key in `key-classes.mjs` and the inventory (five-minute life, removed on use, at most one at a
   time), `tests/storage-inventory.test.mjs` gets a named exception for the one vendored file, and a test asserts the family holds nothing after use. If the exception is
   not acceptable, the alternative is PLC's own thin client against the contract (about 80 lines), which is the fallback in 1.4. A PKCE verifier must never reach the vault log
   (a `plain` key is never vaulted).
3. The issuer signs the person in (its own page) and returns to `/connect/return?code=&state=&iss=`.

### 2.4 The return page `/connect/return`

* **Serving.** A static rule, not a new page: the build writes a rewrite so `/connect/return` serves the app shell (`_redirects`, which the build already lists beside
  `_headers`; the exact rule is a build change in `scripts/build.mjs` and `scripts/headers.mjs`). The header block for that path adds `Cache-Control: no-store` and
  `Referrer-Policy: no-referrer`. `serve.mjs` applies the same file, so local and Pages behave alike.
* **The service worker.** Configured builds bypass the worker on the exact
  return pathname. The request goes to the server and the response is
  `no-store`. There is no offline shell fallback or cache entry for a return
  request. The neutral builds omit the rewrite and the worker bypass.
* **The code is read first and cleared first.** The configured head captures the exact return URL in memory and replaces it with the bare return path before the lock splash reads storage. The app returns to its root after exchange. Startup takes and drops the capture from the head, checks the exact three callback parameters, then passes the captured URL to the issuer client's supported `finishHandoff(config, { callbackUrl })`. The configured issuer and PKCE still bind the exchange. Until the owner publishes this client contract, the return is cleared and refused. Diagnostics must never record the callback URL.
* **The code lives 60 seconds** (identity-client CONTRACT section 4). With the vault on and locked, the person must unlock first. So the order is: exchange the code
  immediately (memory only: needs only `sessionStorage` and the network), verify, hold the verified result in a module variable, then ask the unlock (the existing lock screen),
  then write the record. If unlock is cancelled the result is dropped and nothing is stored. The exchange happens once; a second tab reloading the same URL gets a refusal and the app shows
  "That sign-in has already been used. Start again from Settings > Connections."
* **After success** the page returns to `/` and Settings > Connections shows the linked state.

### 2.5 Verification (recognition only)

The app verifies with the vendored verifier, in this order, each step refusing with a stated code:
1. `verifyDiscovery` and `verifyKeySet` against the **configured root keys**, from a fresh fetch of `/.well-known/cosmoshot-issuer` and `/identity/keys` (the issuer origin and path come from
   configuration; CORS is `*` on both, checked). Sizes bounded before reading (section 4: 32 KiB each; live values are 5,114 and 4,950 bytes).
2. `verifyAssertion(signed, {keySet, revocations: [], audience: clientId, now, accepted: ['S1']})` (CONTRACT.md section 4): audience must equal the client id; `iss` equals the issuer
   origin; lifetime at most 3600 s (live: 300 s default); `nonce` is not used (the live issuer never sets one: no `nonce` in `keys.mjs` or `handoff.mjs`, grepped 2026-12-01).
3. The result is a *branded* verified object (DECISIONS.md 16); the link record is built only from it: `{issuer, subject, time}`.
No assertion, token, code, verifier or name is stored. An optional display name from the assertion is shown once and not kept (question 5 in section 8 if it should be).
**Revocation list:** none is available from the issuer yet (`revocations: []`); recorded as a limit, not hidden.


**Pure flow checkpoint.** `chat/connections/identity-flow.mjs` accepts
signed document text and the draft.1 client's five-field handoff result.
It bounds each text to 32 KiB, verifies the key set before passing it to
discovery verification, and checks the signed endpoints against the selected
issuer and service configuration. The verification calls use zero clock skew.
The recognition assertion must match the selected client, the exact
recognition scope and the subject returned by the handoff. The result carries
a minimal link candidate plus an in-memory deadline equal to the earliest
exchange, signed assertion, signed key-set or signed discovery expiry.
The link store accepts the exact, memory-only verifier proof, and checks the
deadline before waiting and at the write boundary. Plain storage checks it
after coordination and directly before writing. Encrypted storage checks it
after the vault queue and crypto, and while the storage transaction is active
before placing its append request. Passing the deadline after a legitimate
append does not suppress its receipt or visible mirror update. The deadline
and proof are never persisted.
The build and flow apply the same canonical HTTPS issuer origin rules, with
a 256-character subject limit and DNS or IPv4 endpoints. An engine without
`String.prototype.isWellFormed` receives a capability refusal before the
verifier is imported.

The pinned verifier reports `unknown-key` for an unlisted or revoked signer.
The pinned browser client parses the exchange body with `response.json()`
and accepts a bearer when it has the expected format even under a
recognition-only request. The pure flow receives the public projection after
those operations. Resolve body-size enforcement and bearer refusal before
calling the client from the callback. The callback also owns URL clearing and
state and code replay checks. The configured return route, startup and Settings are verified with a synthetic
exchange fixture. The production exchange is gated on the owner-published
client with the captured-URL and bounded-response contract.


### 2.6 Linked state with the issuer unreachable

"Linked" is read from the stored record alone. Nothing is fetched to show it. The page says "Connected to <provider> (as <short subject>)" and, when the cached discovery
document has expired or been removed, says nothing alarming: it is not a verification result. Re-verification is **not** a feature of T32; the cached discovery and key-set pair exist
so a later consumer (T458, T33, P14) can verify offline, and so a momentary failure of the discovery endpoint at link time can use a still-valid cached pair (section 4).

### 2.7 Unlink and an issuer-side change

Unlink removes the one record (and the discovery cache for that issuer if no other link uses it). It changes no chat, no vault, no passkey, no import or export (tested byte for byte, section 5, U1).
It never contacts the issuer (the issuer-side grant stays until the person removes it at the issuer; the page says so in one sentence). No issuer message can lock, unlock,
erase or decrypt anything (section 5, H*).

## 3. The link record

| Decision | Rule | Why |
|---|---|---|
| Where | key `plc.identityLinks.v1` through `appLocal` (`store: local`, class `user`, format 1) | `user` keys are kept in the vault when it is on (key-classes.mjs header; `VAULTED_CLASSES`); the header and key wraps are never touched |
| Not the typed per-chat records | the encounters typed store (`chat/encounters/typed-store.mjs`) owns *per-chat* entities; a link belongs to the person, not a chat | a typed entity needs an owner chat; forcing one would be a new vault semantic and a `plc-vault/2` style header change (DATA-COMPATIBILITY.md "semantic format") for no gain |
| Shape | `{format:1, links:[{id, issuer, subject, linkedAt, via:'handoff'}]}`, at most 8 links, `issuer` is the configured provider id, `subject` the opaque per-app id (max 128, `[A-Za-z0-9._~:-]`) | CONTRACT.md DECISIONS 5 and section 9 name the pair `(issuer, subject)`; it is never assumed equal across issuers |
| Chat-history files | not included; `chat/history`, `chat/transfer` read only the keys they name today (history-io.mjs, backups.mjs) and gain none | an identifier must not travel by accident (DRAFT-REPLY D1a); a test asserts the export and the settings transfer contain no link |
| Protected backup | **not included** (default) | same reason; John may say otherwise (section 8, question 2); `plc-backup/1` would then need a format step (FILE-COMPATIBILITY.md) |
| Erase everything | `eraseEverything` clears local and session storage entirely (`vault-store.mjs` line 818-820), so the key goes with it | no extra path; a test asserts it |
| Vault off | the key is written like every other `user` key: in the browser's own storage, **not** encrypted (this is how chats, presets and characters are kept today) | the card says "inside the vault" meaning the vault's own storage layer, not "only when the vault is on"; the identifier is an opaque per-app id, unlinkable across apps (CONTRACT.md section 6). Requiring the vault would turn an optional feature into a vault prerequisite. **John may decide otherwise** (question 1) |
| Writes | through a write scope with a freshness proof, **reusing the T1666 mechanism**, not copying it | link, unlink, lock and second-tab writes are shared-state writes (concurrency rule). T1666 (write scope) and T1700 (preset store) are in flight; T32's store waits for them to land and then uses the shared helper |

## 4. Storage and compatibility

### 4.1 New keys and databases

| Name | Store | Class | Format | Content | Bounds |
|---|---|---|---|---|---|
| `plc.identityLinks.v1` | local | `user` | 1 | the link records (section 3) | 16 KiB; 8 links; unknown fields kept (`keepUnknown` pattern of `chat/threads.mjs`) |
| `plc.identityDiscovery.v1` | local | `setting` | 1 | per configured issuer: the verified discovery document and key set as received (strings), `fetchedAt`, `expiresAt` = the document's own `expires` | 32 KiB per issuer, 8 issuers; entries removed when `expires` passes or the provider leaves the list; verified again on every read before use (never trusted from storage) |
| `cosmoshot.identity.flow.<state>` | session | `plain` | 1 | the handoff state and PKCE verifier, written by the vendored client under its own name | one at a time (a new flow clears older ones); five minutes; removed on use |
| *(coordination)* `plc-connections-coord` | IndexedDB | `plain` | 1 | the freshness record of the shared write scope (same shape as `plc-characters-coord`) | inventory entry required (T1666 review finding 1) |

All four go into `chat/vault/key-classes.mjs` and `docs/evidence/encryption/storage-inventory.json` (`tests/storage-inventory.test.mjs` fails otherwise) and into the
generated `docs/DATA-HANDLING.md` (`npm run data-handling:check`). The vault stores `user`, `setting` and `transient` keys when on; the PKCE state is `plain` on purpose so
a verifier is never written to a vault log. No key holds a token, a code, an assertion or a name.

### 4.2 What DATA-COMPATIBILITY.md requires, in order

* **Two releases.** A new key is unknown to an older build; an older build turning the vault on would leave it unencrypted (DATA-COMPATIBILITY.md "A newer store, an older vault",
  "Not claimed"). The staging comes from the configuration: **release A** ships the classification, the reader, the inventory, the format number, the snapshot and the tests, with
  **no row shown** in any build that lacks `identityProviders` (every neutral build, and our own site until its `site-config.json` names a provider). **Release B** is when our site
  configuration names the issuer and the row appears. Between A and B no one can write the key. That gives a reader/classification release before any writer, as the document asks.
* **Snapshot.** `tests/data-fixtures.test.mjs` fails "until a snapshot exists from a build that writes it". The snapshot script drives the real app; for this key it needs a build with a test provider
  in configuration and a stubbed issuer (a local fixture server serving a signed discovery/key set/exchange). Capture it from that build (plain and vault), and record it as snapshot 013 (or the next number).
  `data-upgrade.e2e.mjs` then proves older snapshots load into the new build and the new snapshot loads under it.
* **Format guard.** A store marked newer in `plc.formats.v1` is read, never written, and the app says so once. Add the two new stores to `chat/vault/data-formats.mjs` inputs (they follow the `...vN` rule).
* **File compatibility.** Unchanged: no chat-history or backup field is added (FILE-COMPATIBILITY.md), so no snapshot of files is needed; tests assert this.

## 5. Tests

Naming: pure unit tests in `tests/identity-*.test.mjs` (node:test), browser suites `tests/e2e/identity-link.e2e.mjs` (Chromium, then real WebKit and the iPhone), a fixture issuer
`tests/helpers/fixture-issuer.mjs` that signs with the vendored profile (a *test-only* signer; never shipped, never an issuer name in app code).

### 5.1 Hostile responses (each must change **no** vault, key, lock or chat state and show the one plain refusal)

| # | Case | Invariant it proves |
|---|---|---|
| H1 | forged assertion (signature of another key) | nothing is stored; `bad-signature` |
| H2 | assertion signed by a revoked or non-listed key | refused (`key-not-acceptable`); no link |
| H3 | replayed assertion (the same `jti` twice, same code twice) | second use refused; at most one link record per `(issuer, subject)` |
| H4 | wrong issuer (`iss` differs from the configured origin) | refused |
| H5 | wrong audience (`aud` = `plc-dev` on production) | refused: the client id is configuration |
| H6 | expired and not-yet-valid assertions; lifetime over 3600 s | refused; skew bounded to 300 s |
| H7 | oversized assertion, discovery document, key set, name, scopes (over each CONTRACT.md section 12 limit and the 32 KiB fetch bound) | refused before parsing; memory bounded |
| H8 | discovery document naming another key set; key set not signed by a configured root | refused; no trust on first use |
| H9 | key-rotation document (succession) the app does not apply; a revoked root | no state change; the Connect row says the provider needs an update from the site |
| H10 | `state` mismatch, missing, reused, over five minutes old; `iss` mismatch; extra query parameters; duplicated parameters; code over 43 chars | `identity_state_invalid` / `identity_callback_invalid`; the flow key is removed |
| H11 | code injection in the redirect (HTML, script, `javascript:`, a long value, a fragment) | the page renders nothing from the URL; the URL is cleared before parsing |
| H12 | an issuer response carrying vault-shaped data (a header, a wrap, a `plc-vault` field, a command to lock or erase) | unknown fields refused (`unknown-field`); the vault is byte-identical before and after |
| H13 | issuer unreachable, 5xx, a CORS failure, a redirect from the exchange (`redirect: 'error'`) | one `needs-attention` message; nothing stored; the app works |
| H14 | a downgrade: `suite` S1 where the configuration requires L1 for the discovery document | refused |
| H15 | a hostile `name` (markup, control characters, 65 characters) | shown escaped or dropped; never executed |

### 5.2 Parallel actors and abrupt recovery (card requirement; 20 repeats; stated invariants)

Following the `concurrency` skill: real parallel actors on a scratch copy, invariants stated in the file header, a control that fails without the protection.

* **Actors:** link in tab A while tab B unlinks, tab C links the same issuer, the vault locks mid-write, a second tab holds the exclusive writer (read-only), a tab is
  closed and a process is SIGKILLed between the write-ahead record and the write (the real-process pattern of `tests/character-store-crash.test.mjs`).
* **Invariants:** (I1) at most one record per `(issuer, subject)`; (I2) a reported success is stored and survives reload; (I3) a refused or interrupted write leaves the previous value byte-identical;
  (I4) an unlink never removes any other key (the whole storage minus the one record is byte-identical); (I5) a locked or read-only tab writes nothing; (I6) no state is stored for a
  failed verification; (I7) after any interruption the next start settles forward or back by what the tab sees and shows the right state.
* **Sizes:** 4, 8 and 16 simulated tabs times 20 repeats in the unit tests (the reviewer's fake lock and fake IndexedDB, T1666), 20 repeats of every real-process kill, and the
  browser suite at 4/8/16 tabs on Chromium and real WebKit (T1666 showed WebKit loses writes that Chromium keeps: the Mac run is part of the Done-when).
* **Mutation checks:** at least 12 of our own on the verifier wiring and the write path (skip audience, skip `iss`, skip state, accept expired, drop `jti` memory, store the assertion, write
  before verify, skip the freshness proof, skip read-back, ignore the vault-locked guard, accept a second record, unlink removes extra keys); each reported killed, survived or equivalent.

### 5.3 Other tests

| # | Test | Invariant |
|---|---|---|
| N1 | neutral build scan (`app`, `runkit`): no issuer name, no root key, no host added to `docs/evidence/split/network-origins.json`; `neutrality.test.mjs` green; no request on load | standalone unchanged |
| N2 | with an empty list the Connections row is absent and `plcApp` exposes nothing | defaults unchanged |
| N3 | with a list, nothing is fetched until Connect is pressed (network spy) | contacted only on a press |
| U1 | link then unlink: every other stored key and database byte-identical to before (plain and vault) | unlink removes only that record |
| U2 | export of chat history and the settings transfer contain no link; the protected backup contains none | not in files |
| R1-R5 | the return page: code cleared first; no code in logs, `caches` keys, the service-worker cache, history entries, `document.referrer` of a later navigation; no dev diagnostic captures the query | the code does not leak |
| S1 | storage inventory, key-classes and data-handling tables agree; erase-everything removes the key; a newer-format store is not written | compatibility |
| V1 | the vendored verifier equals its lock (`vendor_check.py check`); a build with a changed byte fails | vendoring |
| B1 | real browser: Chromium, real WebKit (Mac), iPhone: the whole flow against the **fixture issuer** and, as a separate actual-scope run, against `account.aiofourown.com` with the real `plc-dev` row | fixtures and actual scope stated separately |
| T1 | timing: verification of discovery, key set and assertion on the iPhone 15 Pro (ML-DSA-65 verify in JS), no long task over 200 ms without a progress message | usable on a phone |

## 6. Neutrality, network inventory and wording

* **Neutrality:** the delivery scan (rules pinned in `tests/neutrality-rules.json`, engine vendored) must find nothing of ours in `app` and `runkit`. The provider list, the root keys and the client id
  appear only in the site configuration; the vendored verifier carries no product or app name (DECISIONS.md 19; a test there greps for it).
* **Network inventory:** `npm run inventory:check` stays unchanged for neutral builds. For our site build, the only new request is to the configured issuer origin after the press: the endpoints
  are `/.well-known/cosmoshot-issuer`, `/identity/keys`, `/identity/exchange` and the authorization navigation; `docs/DATA-HANDLING.md` and the help text get one sentence naming what is sent
  (client id, redirect, code challenge, state, scope on the navigation; the code and verifier on the exchange) and that the app sends nothing else and keeps no token.
  `docs/evidence/split/network-origins.json` gains paths only (`OWN_FETCH` pattern for `/connect/return`), no host.
* **Wording** (for Brand and ui_team to approve; none is invented as final): row "Connect an identity provider"; linked "Connected to <provider>"; unlink "Disconnect"; refusals use the codes' plain
  versions; never "customer" or "account"; "user" only descriptively; the provider name and subject are data; one sentence: "This connection tells <provider> you are here. It does not unlock or change anything on this device."

## 7. Step plan (ordered; each step is one small commit set with its tests)

| Step | Work | Needs | Independent review? | Real devices |
|---|---|---|---|---|
| 0 | this document; the Platform message (1.4) and the T32 note | none | no | no |
| 1 | vendor `issuer-verifier` (and `issuer-client`) into `vendor/identity/`, update `vendor.lock.json`, test `vendor_check.py check` offline | Platform packages (1.4) | no | no |
| 2 | `site-config.json` key `identityProviders` in `public-site.mjs` (validation, `clientConfig`), the run-kit and test fixtures, `docs/SITE-LAYER.md`, `docs/APP-CONFIG.md`; N1, N2 | none (can start now) | no | no |
| 3 | pure flow module `chat/connections/identity-flow.mjs`: build config, verify discovery/key set/assertion, produce the link record; fixture issuer; H1-H15 | step 1 (a local copy until then) | **yes** (security) | no |
| 4 | storage: key classes, inventory, data-handling, `plc-connections-coord`, the link store on the shared write scope, I1-I7 at 4/8/16 x 20 and real-process kill; U1, U2, S1; snapshot 013; the two-release staging (release A) | T1666 and T1700 landed (shared mechanism) | **yes** (vault path, mandatory) | no |
| 5 | Settings > Connections row and page; `plcApp` entries; the wording with Brand and ui_team; N3 | step 3, 4 | no (ui_team looks) | no |
| 6 | `/connect/return`: build rewrite, headers, service worker behaviour, the early-boot handler, R1-R5 | step 3 | **yes** (leak surface) | no |
| 7 | browser suite `identity-link.e2e.mjs` on Chromium against the fixture issuer; add to `.github/workflows` suites where the repo runs them | steps 5, 6 | no | no |
| 8 | real WebKit on the Mac: the whole suite, 4/8/16 tabs, return page, vault locked at return | step 7, Mac free | no | Mac |
| 9 | iPhone: flow, ML-DSA-65 timing (T1), unlock-then-link ordering with the 60 s code | step 7, iPhone free | no | iPhone |
| 10 | actual-scope run against the live issuer with the real `plc-dev` row (dev site only), recorded apart from fixtures; then `plc` on production only after release A has shipped and Platform confirms the rows | steps 1-9, the issuer rows live | no | iPhone or Mac |
| 11 | docs: `docs/CONNECTIONS.md`, `docs/ARCHITECTURE.md` (folder), `docs/DATA-HANDLING.md` regenerated, the Help sentence (through the site layer), board notes with the table of what was and was not run | all | no | no |

Done-when, mapped: trust list as configuration with an empty default (2), PKCE and recognition only (3, 6), verification against the cached discovery (3, section 2.5), link inside the vault, not header/wrap/files (4), unlink removes only that
record (4, U1), hostile responses change nothing (3, H*), works with the issuer unreachable and with none configured (4, 5, N2), classified key plus snapshot (4), real-browser run with two issuers (fixture A then B, remove A: step 7 uses
two fixture issuers; the "self-run issuer from T422" is the second issuer in step 10 if Platform provides one), actual scope stated apart from fixtures (10).

### What cannot be done until something else exists

| Item | Blocked by | Owner | Ask |
|---|---|---|---|
| Vendor lock for the verifier and client | forge packages `issuer-verifier`, `issuer-client` | Platform | the message in 1.4 |
| The root public keys of `account.aiofourown.com` in a pinned form, and how rotation is announced | Platform's published answer | Platform | same message |
| A second issuer for the "link to A then B, remove A" run | a T422 self-run issuer on a test host (the archive is `/cosmoshot/store/platform/issuer-core/issuer-selfrun-2447b729a540.tar.gz`) or the fixture issuer | Platform / PLC | PLC can run the self-run archive itself on Boiler for the fixture run; the actual-scope second issuer is optional and stated as such |
| The shared write-scope freshness mechanism | T1666 landing, then T1700 | PLC | order of work (step 4) |
| Brand's and ui_team's wording and look of the Connections row | their review | Brand, ui_team | send the preview after step 5 |
| Production client row confirmation (`plc`) | Platform | Platform | after release A |

## 8. Risks and open questions for John (real decisions only)

1. **Vault off.** May a person link an identity provider with the vault off? Proposed rule: **yes**, the record is stored like every other `user` key (browser storage, not encrypted, as chats are today); the card's "inside the vault"
   means the vault's own storage layer when it is on. If John wants "vault required", the Connect button is disabled without the vault and the row says so; that is a smaller test surface and a visible dependency on an optional feature.
2. **Protected backup and chat-history files.** Default **not included**. Say if the protected backup (`plc-backup/1`) should carry links (it needs a file-format step, FILE-COMPATIBILITY.md, and a snapshot of files).
3. **Connection registry (T881).** The card's scope text mentions an independently usable registry under APP-CONNECTIONS. Proposed: **not part of T32's Done-when**; the Connections row is T32's own and does not need the registry; adopting
   `connection-registry 1.0.0` is a separate card. Confirm that T32 closes without it.
4. **Size on the saved copy.** The verifier closure is about 0.7 MB. Proposed: part of the saved copy so the app can verify offline later. Alternative: on demand like `chat/vendor/voice/` (the first Connect needs a connection anyway).
5. **Display name.** The assertion's optional `name` is shown once and not kept. Say if the link record should keep it.

Risks stated without a decision: the verifier has never run in a browser (the first run is ours); ML-DSA-65 timing on a phone is unmeasured; the root key is online at the issuer (DECISIONS.md 7), so a root rotation needs a
configuration update in PLC and a release; the live issuer's `nonce` and revocation list are not used yet; the 60-second code makes the unlock-before-write order essential; the two shared-state fixes (T1666, T1700) must land first.
