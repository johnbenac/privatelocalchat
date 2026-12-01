# Issuer security contract and verifier package, 0.1.0-draft.1 (T1607)

PROVISIONAL and platform-owned; not a Cyberplanetary standard (no standard for identity issuers exists). Licence: AGPL-3.0-only.
Built on the programme cryptography profile **draft.3** (`contracts/crypto-profile/0.1.0-draft.3`, vendored unmodified in `profile/`, exact commit and file hashes in `profile/VENDORED.json`).
Not accepted: no independent reading, no second implementation, no run in a browser, a Worker or Node 20. A reader may conclude that this text and `issuer.mjs` agree and that
`check.mjs` passes; they may not conclude that the design is reviewed or certified.

This document defines **data, messages and states**. It defines no screen, no step and no friction; anything an interface shows is that interface's own choice.
Words are used as in `PROPOSAL.md` section 2 (identity issuer, client, assertion, subject, recognition, owner, per-application subject id, key set, discovery document, link record, binding log).

## 1. What recognition is, and what it is not

**Possession, not personhood.** An assertion says: a credential was proven to the issuer. A passkey, a key proof or a delegation proves that a key was *held and used*. It does not prove a person,
a human, an AI, a legal identity, a payment, a permission or a customer. **A signature does not prove a person**; the contract carries no verified-identity field and takes on no identity-verification
obligation. "Owner" means an account holder who approved a binding: tracing ends at an account holder, not at a legally identified person. Recognition is separate from permission, payment and customer status.

## 2. Signed records (the envelope)

Every signed thing here is a **signed record** of the profile: `{record, signatures}`; `record` is canonical JSON (RFC 8785) with `type`, `suite`, `kid` (the issuer of the record), `created`, `expires`
(integer seconds) and the members below; `signatures` is an array of `{suite, kid, sig}` that is not part of the record's identity (`recordId`). Unknown members are refused. Types are lower case.
The suite is S1 (Ed25519, 30 days or less) or L1 (Ed25519 **and** ML-DSA-65, both verify). The profile's rule 6 makes the whole `cosmoshot/` namespace L1 unless the type is named as S1-allowed.

| Type | Suite | Signed by (`kid`) | Section |
|---|---|---|---|
| `cosmoshot/session-assertion` | S1 | an issuer `sign` key of the key set | 4 |
| `cosmoshot/key-set` | L1 | a root key of the issuer | 3 |
| `cosmoshot/discovery` | L1 | a root key of the issuer | 3 |
| `cosmoshot/key-succession` | L1 | the old key | 5 |
| `cosmoshot/key-revocation` | L1 | the key itself or a root key | 5 |
| `cosmoshot/binding-log-entry` | L1 | an issuer L1 key | 7 |
| `cosmoshot/link` | L1 | the person's own signing key | 9 |
| `cosmoshot/endorsement` | L1 | the endorser's key | 9 |
| `cosmoshot/attestation` | L1 | an issuer L1 key | 8 |

The invitation contract (draft.2) uses `cosmoshot/invitation` and `cosmoshot/revocation`; the key revocation here is a different type so no body shape is shared between two contracts.
Every `verify*`, `resolveOwner`, `verifyKeyProof` and `planInboundSignIn` returns `{ok:true, ...}` or `{ok:false, code, message}` and never throws; the small helpers (`deriveId`, `rootsOf`, `applySuccession`, `keyFingerprint`, `keyProofMessage`, `nextBindingFields`) throw an Error with a `.code` on a bad argument.

## 3. Key sets, discovery document and trust

**Trust list** (configuration, never code): `{issuers: {<issuer id>: {rootKeys: [{kid, ed25519, mldsa65}]}}}`, public keys base64url. An app, a host or our own issuer keeps its own. Per-issuer identifiers are
never assumed equal. Nobody needs our permission to run an issuer, appear on a list or use an app with no account: a verifier is given its own list and verifies with nothing else.

**Key set** (`cosmoshot/key-set`, L1, signed by a root key from the trust list): `subject` (issuer id), `version`, `keys: [{id, purpose, suite, status, created, expires, publicKey}]`. Purpose is `sign` (suite S1: `{ed25519}`,
or L1: `{ed25519, mldsa65}`) or `encrypt` (suite K1: `{xwing}`); **a key serves one purpose**. Status is `active`, `superseded` or `revoked`. Every public key passes the profile's admission check
(strict Ed25519: canonical, not small order, prime-order subgroup; ML-DSA-65 length). Key ids are unique within the set. Several keys per purpose are allowed.
`verifyKeySet` returns a frozen, **branded** result: later functions accept only that object (a look-alike is refused with `not-verified`).

**Discovery document** (`cosmoshot/discovery`, L1): `subject`, `endpoints` (name to https URL), `keySetId` (the key set's record id), `keySetVersion`, `suites`. Apps cache it, so linked state shows when the issuer is unreachable.
Given the verified key set, `verifyDiscovery` refuses a document that names a different set. The discovery document stays at one URL; assertions and key sets verify from it with no call to the issuer.

## 4. Assertion

`cosmoshot/session-assertion`, S1, lifetime at most `assertionSeconds` (3600; our issuer uses 300 by default). Members: `iss`, `sub`, `aud`, `scopes`, `jti`; optional `kind`, `owner`, `onBehalfOf`, `name`, `assurance`, `nonce`.
- `sub` is the **per-application subject id** (section 6), an opaque id; the raw account id is never a member and any other member is refused (`unknown-field`).
- `aud` is the audience (client id) and must equal the verifier's own `audience`. `scopes` are generic words ("recognise", "display-name"); no scope names an app.
- `kind` (optional claim, never verified): `person`, `software-agent` or `organization`.
- `owner` (the **owner claim**) is allowed only with kind `software-agent`: the owner's per-application id for this client. `onBehalfOf` names the principal by per-application id and needs an owned agent.
  A verifier refuses a software-agent assertion without an owner claim (`unowned-agent`) unless the consumer sets `requireOwner: false`; our issuer issues none.
- `name` is optional plain text, 1 to 64 characters, no control characters; an app escapes it. When absent the page says "Signed in".
- `assurance` lists the **types** present (words), never evidence. Empty for everyone today.
- It carries no payment, permission or customer data. Verification needs: the verified key set, the revocations (verified results), `audience`, `now`, optional `skew` (0 to 300), `accepted` suites (default `['S1']`).
  A verifier removes S1 from `accepted` when a large quantum computer is credible; assertions are then refused with `suite-refused`.
A signing key is acceptable when it is in the verified key set with purpose `sign`, is not revoked, the record's `created` lies inside the key's own window, and no verified revocation of it is effective at `created`.

## 5. Key succession and revocation

**Succession** (`cosmoshot/key-succession`, L1, `kid` = the OLD key): `subject`, `new` (new key id), `newKey` (`{ed25519, mldsa65}`), `join` (true: the new key joins the old one's family, for example an ML-DSA key
joined to an Ed25519 key; false: it replaces it). `applySuccession(rootKeys, result)` returns the new root-key list. **Revocation** (`cosmoshot/key-revocation`, L1): `subject`, `target` (key id), `at` (effective
from, seconds). A record the target signed with `created` before `at` stays valid; at or after `at` it is refused. A revocation is signed by the key itself or by a root key; for an owned agent's key, by its owner through the binding log (section 7).

## 6. Per-application ids, owner claims and the one audited owner-resolution function

`id = prefix + keyVersion + "." + base64url(HMAC-SHA-256(secret, "cosmoshot/id/v1\0" purpose "\0" clientId "\0" accountId))`, prefix `p` (purpose `subject`) or `o` (purpose `owner`). The 32-byte server secret is
versioned so it can rotate and old ids still resolve through `subject_ids`. A different client yields a different id for the same person (apps cannot join a person across apps). The id never contains the account id.
`resolveOwner(claim, {clientId, lookup, audit, now, actor})` is the **only** function that turns an owner claim into an account. It is issuer-internal and never exposed to apps; it writes an audit entry
(hashes, never the claim or account in the clear) **before** it answers, for a hit and a miss alike; if the audit sink fails there is no answer. **No access policy is set yet** (who may call it is a decision still held for the approver).

## 7. Ownership binding log

Signed, append-only, hash-chained. Each entry (`cosmoshot/binding-log-entry`, L1, `expires` = `created` + 100 years) has `seq` (1, 2, 3 ...), `prev` (`genesis` or the previous entry's record id), `action` (`bind`, `revoke`, `transfer`),
`agent {kid, key}`, `owner` (the issuer's internal account reference, never published), `scopes`, `validUntil` (seconds or null), `approval` (the owner's passkey assertion **as given**: `credentialId`, `clientDataJSON`,
`authenticatorData`, `signature`, base64url), `retention {until, policy}` (the fields exist; **no policy**: `policy` is null) and, for a transfer, `to` and `toApproval` (both owners sign). Nothing is edited.
The issuer verifies the WebAuthn approval before it appends; this package checks the shape and the chain. `verifyBindingLog` checks every signature as of the entry's own creation time, contiguous `seq`, `prev` links,
non-decreasing time, and derives the state (agent key id to owner, scopes, validity, status). Our issuer recognises **no agent without a binding**; the chain of delegation ends at an owned agent.
The database enforces the same (schema fragment 06): update and delete are refused, a gap in `seq` and a wrong `prev` are refused.

## 8. Assurance list

Empty for every account today. Each entry is a signed `cosmoshot/attestation` (L1): `account` (internal reference), `attestation` (a word: payment, age, identity ...), `attestedBy`, `evidence` (**a hash `sha256:...` or an
external id `ext:...`, never the evidence**), `retention`. Later checks add rows; no schema change. Assertions carry the types present only. No personal data lives in the identity: no name, address, document or contact.

## 9. Link records, endorsements, exit

**Link record** (`cosmoshot/link`, L1, signed by the person's own signing key): `local {issuer, subject}` and `remote {issuer, subject}`: the person's claim that two identifiers are the same person. Used to move between issuers or
hold several. It does not establish personhood, authorise a move or carry permissions; the receiving system decides which evidence to accept. A published signing key is linked to an issuer subject only by such a record.
**Endorsement** (`cosmoshot/endorsement`, L1): `about {kind: digest|key, value}`, `claim` (a word), optional `scope`, `supersedes` (record id), `owner` (an owned agent's endorsement carries its owner claim). Trust is local policy: no score, no
count, the issuer is not a trust root. **Exit**: a person exports what is theirs, adds a link to the new issuer and removes the old; a person's key may be the lasting identifier.

## 10. Key-proof account creation (defined; built with T422 and T7)

An agent, or a person who prefers a self-held key, proves an Ed25519 key by signing `cosmoshot/key-proof/v1 NUL purpose NUL issuer NUL challenge NUL expires` (`keyProofMessage`) for a challenge of 32 random bytes that
lives `keyProofSeconds` (300) or less. Purposes: `register`, `sign-in`, `agent`. `verifyKeyProof` admits the key (not small order) and returns the credential `{kind:'key-proof', suite:'S1'}` and **no recovery code**: such an account has no
passkey and no recovery, so a lost key is a new identity. A passkey account is the default page; the key-proof route is an advanced option reached from a plain link and changes nothing on the default page.

## 11. Inbound federation (defined; the sign-in route is built when first needed)

Our issuer keeps its own list of other issuers whose assertions it accepts for sign-in to our hosted services. **The list is empty at launch**; its entries are the operator's decision. `planInboundSignIn` takes a
verified assertion, that list and a lookup into `external_identities` (schema fragment 03, empty and unused until then) and returns a plan: `inbound-disabled` (list empty), `issuer-not-trusted`, `sign-in` (the pair is linked to an account)
or `create-account` (a first sign-in: a new account of ours and a link record for `(issuer, subject)`, with no credential of ours). Writing the plan is the later route's job. Identifiers are the pair `(issuer, subject)`, never assumed equal across issuers.

## 12. Limits (N17)

Every entry point bounds its input before it reads it, on top of the profile's own (record 256 KiB, text 512 KiB, depth 32, 8 signatures per record, skew 300).
| Limit | Value | Applies to |
|---|---|---|
| string | 256 | free strings |
| name | 64 | display name |
| scopes | 32 | scopes per assertion or entry |
| keys | 32 | keys per key set |
| endpoints | 16 | endpoints per discovery document |
| url | 512 | one endpoint URL |
| trustIssuers | 256 | issuers on a trust or inbound list |
| rootKeys | 8 | root keys per issuer |
| revocations | 1024 | verified revocations given to one verification |
| assurance | 16 | assurance types per assertion |
| logEntries | 10000 | entries per `verifyBindingLog` call |
| approval | 4096 | one approval member, characters |
| assertionSeconds | 3600 | assertion lifetime |
| keyProofSeconds | 300 | key-proof challenge lifetime |

## 13. The identity schema

Source form: eight fragments in `schema/` applied in order `01` to `08`; target form: `schema/all.sql` (the same bytes concatenated). `schema/MANIFEST.json` lists each fragment with its sha256, its tables and each
table's class; `check.mjs` regenerates both and refuses a difference. All fragments are additive (`CREATE ... IF NOT EXISTS`, nothing altered or dropped) and load after `foundation/schema.sql` (they reference `accounts`) and next to
`foundation/identity-schema.sql`.

| # | Fragment | Tables | Class |
|---|---|---|---|
| 01 | clients | `clients` (per-client `revision`, no fixed count; trust tier; status) | public |
| 02 | credentials | `account_credentials` (a **kind**: passkey, key-proof, delegation; a **suite**: passkey, S1, L1) | public |
| 03 | external identities | `external_identities` (issuer, subject, account) | **secret-bearing** |
| 04 | subject ids | `subject_ids` (client, purpose, id, account, key version) | **secret-bearing** |
| 05 | key sets | `signed_records`, `key_sets` | public |
| 06 | binding log | `binding_log` (triggers: append-only, gap-free, chained) | **secret-bearing** |
| 07 | assurance | `assurance_list` (empty) | **secret-bearing** |
| 08 | audit log | `audit_log` (append-only) | **secret-bearing** |

**Secret-bearing** means: a leak breaks unlinkability between apps or ties an outside identity or an agent's owner to an account. No table holds a signing key, the server secret or the recovery pepper: those are Worker secrets
generated on a custody host (N21) and never in the database. The older `credentials` table of `foundation/schema.sql` is left alone (developer-service passkey rows); the issuer uses `account_credentials`, so both load side by side.
**Clients**: adding a client changes no other row; changing or removing a client or one of its scopes raises only that client's `revision`, which invalidates only that client's grants; clients are created by the operator, never from a request body.
**Retained-snapshot compatibility rule**: within draft.1 a fragment is never altered; a later change is a new fragment (a new table) or a new major version. A snapshot taken before a fragment existed therefore restores into a
database that has it, with the newer tables empty and the older rows untouched (tested: snapshot of 01 to 04 loaded under 01 to 08). A snapshot taken from a newer schema is not restored into an older verifier's database.
**Synthetic test rows** (`schema/synthetic.sql`): plain words and small numbers only (nothing resembles a key, token or real identifier); `check.mjs` refuses a long random-looking string in them.

## 14. Verifier package and what to vendor

Vendor `issuer.mjs`, `profile/` (profile.mjs, vendor/, vendor-manifest.json: copied unmodified; `node vendor.mjs check` proves it) and this file. It is pure code: no clock (the caller passes `now`), no randomness,
no network, no storage, no process; it needs `String.prototype.isWellFormed` (Node 20, Chrome 111, Firefox 119, Safari 16.4). It implements profiles S and L. Profile K (sealing) is the profile's own `seal` and `open`; the key set
carries the K1 public keys. `issuer.mjs` exports the app-facing verifiers and the issuer-internal functions side by side; `resolveOwner`, `deriveId` and `nextBindingFields` are issuer-internal and an app has no use for them.

## 15. Limits of this draft

Not built: identity verification of any kind, a sign-up field beyond the passkey prompt, web-of-trust computation or scoring, endorsement discovery and ranking, key transparency, group E2EE, SLH-DSA, a retention period, a legal-request process.
The delegation record (a signed, scoped, expiring delegation presented by an agent) is not a record type in this draft: delegation is expressed by `onBehalfOf` on an owned agent's assertion (see DECISIONS.md).
The owner-resolution access policy is unset. WebAuthn verification of an `approval` is the issuer's job (T422/N22), not this package's. No browser, Workers or Node 20 run; no second implementation; no independent reading.
Boundaries unchanged: "traceable to a human" means traceable to an account holder; the platform operator is not yet a legal entity.
