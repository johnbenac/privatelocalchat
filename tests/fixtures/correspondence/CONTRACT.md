# Correspondence statement, 0.1.0-draft.1 (T1634)

Provisional, Platform-owned, AGPL-3.0-only. Consumer: T1635 (PLC). A consumer vendors `correspondence.mjs`, `check.mjs`, `fixtures/vectors.json`, this file, and the
issuer package it imports (`contracts/issuer/0.1.0-draft.1/issuer.mjs` and `profile/`). Run `node check.mjs` (Node 22). Regenerate fixtures with `node make-fixtures.mjs` (a rerun changes the
hedged ML-DSA signatures, so a consumer pins the committed `vectors.json`).

## What it says, and what it does not

A statement records that two issuers each signed, with their own root key (suite L1), a half-statement naming the same two issuer-scoped subject identifiers for one
audience (an app's client id), after the person confirmed the exact words below. **A signature proves only that the issuer signed this record under its own rules. It does not
show the two subjects are the same person, authorise a migration, or carry any permission or payment.** Each receiver decides which issuers and which evidence it accepts;
accepting a statement is local to that receiver and changes nothing at either issuer. T1627 (the concept) is a semantic reference only; T1637 is not an interoperability claim: this is
the same implementation run as two instances, not two independent implementations.

## Records

Half-statement (a signed record of the cryptography profile, type `cosmoshot/correspondence`, suite L1, signed by the issuer's root key `kid`):
`version` 1, `statementId` (opaque id, equal in both halves), `issuer` (the signer's origin), `local` {issuer, subject} (the person's per-application subject id at this issuer for
`audience`), `remote` {issuer, subject} (the other issuer's identifier), `audience` (client id), `scope` (only `recognition-continuity`), `confirmation` {`text` digest, `at`}.
Lifetime 30 days or less (default 7). Unknown members are refused.

Bundle: `{version: 1, halves: [a, b]}`, each half the signed object or its exact signed text (at most 16 KiB).

## Person confirmation contract

The person confirms in an authenticated session at EACH issuer. The words are `CONFIRMATION_TEXT` in `correspondence.mjs`; every half carries `sha256:` of those exact bytes
(`CONFIRMATION_DIGEST`). An issuer signs a half only when it is given the exact text for an account that exists (`issueHalf`, trusted server code; it is not an HTTP route in this draft).
A different text, an unknown account or a missing confirmation signs nothing. The UI of the consumer must say what was confirmed: that the two sign-ins are both the person's and
that the app may keep recognising them as one, with no permissions or payment moved.

## Offline verification (`verifyStatement`)

Inputs are all local and passed in: `trust` (this verifier's own list of issuers and their root keys), `cache` (`{issuer: {fetchedAt, keySet}}`, the issuer's signed key set as last
fetched), `audience` (the verifier's own client id), `now` (seconds), optional `skew` (0 to 300), `cacheSeconds` (default 7 days, at most 30) and `revocations`. It returns
`{ok:true, id, statementId, pair, audience, scope, expires, halfIds}` or `{ok:false, code}` and never throws. Both halves must verify (both L1 components) with a listed root key
that is not revoked at the half's creation; be from two different trusted issuers; have the same statement id and audience (equal to the verifier's own); mirror each other exactly;
carry the confirmation digest; be inside their validity; and each issuer needs a cached key set that verifies against the listed roots, is inside its validity and was fetched at most
`cacheSeconds` ago. A missing or stale cache refuses; it is never silently skipped. Codes: `bad-bundle one-sided same-issuer untrusted-issuer bad-signature expired not-yet-valid
wrong-audience mismatch confirmation-mismatch bad-record bad-lifetime revoked-key no-cache stale-cache bad-policy unreadable`.

## Relying-party acceptance (reference: `foundation/issuer/correspondence.mjs`)

Default policy accepts nothing. An app that turns acceptance on resolves sign-ins to its own people. A verified statement is single use. One side must already be known; the other
joins that person. If both sides are already known, the older person is kept and the newer is folded in only when it holds that one identifier; otherwise the statement is refused
(two histories are never merged). The decision is the app's, is recorded with the statement id, and `withdraw` removes the added identifier. Continuity exists only after
confirmation at both issuers AND the app's acceptance.

## Limits of this draft

No HTTP route to issue a half and no UI; no persisted statement store at an issuer; no revocation feed for statements (short lifetime and withdrawal only); one scope; the
two-instance proof is the same implementation, run in `foundation/test/issuer-correspondence.test.mjs` (both directions, refusals, 20-round concurrency).
