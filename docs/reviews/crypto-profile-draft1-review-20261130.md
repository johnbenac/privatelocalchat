# Independent review of the programme cryptography profile (T1602), delivered under T1606

**Status of this document.** A PROGRAMME-INTERNAL independent review: a careful read, a parameter-and-design check and adversarial testing. It is NOT a certification and NOT an external cryptographic audit. The reviewer is an AI agent with no cryptography-audit credentials.

| item | value |
|---|---|
| Target | repository `/cosmoshot/platform`, commit `6dece47d94cf3585e688b229c14c99062bc5f5d8` (object type `commit`, verified), folder `contracts/crypto-profile/0.1.0-draft.1/` |
| Export | `git archive 6dece47 contracts/crypto-profile` into `/var/lib/cosmoshot/plc-t1606/src/` (read-only use; nothing written in `/cosmoshot/platform` or `/cosmoshot/privatelocalchat`) |
| Pins verified | sha256 `FILES.sha256` = `dad13e7176b3bd6e500890558f8229b6631302471922a3f8caccb39c6296e0b6` (matches `dad13e71...`); `PROFILE.md` = `a93c488a33c63a4c459654cb5580f8ee4e640b8b745d3f7c9091f880d9856123` (matches); `INVENTORY.md` = `a5c3e5be672d38a6a77d6709df83b2709743cdd84fdb607fc55fc64c64c84c94` (matches). `sha256sum -c FILES.sha256`: 88 of 88 OK, and the set of files in the tree equals the pinned set plus `FILES.sha256` itself. |
| Checks | `node check.mjs` = `131 passed, 0 failed`. Run on **Node v20.19.6** (the box's node; Node 22 is not installed here and the package ships none), not the Node 22.22.2 the author names. 0.5 s. |
| Date | 2026-11-30 |
| Reviewer | Claude (AI), acting for the plc team (card T1606) |
| Evidence | `/var/lib/cosmoshot/plc-t1606/` (probe scripts in `probes/`, outputs `adv-output.txt`, `adv2-output.txt`, `mutation-run.txt`, `mutation-results.json`, `vendor-mutation.txt`, `vendor-compare.txt`, `check-baseline.txt`, upstream downloads in `ref/` and `up/`, `SHA256SUMS`) |

## Conflicts

1. The plc team wrote the Private Local Chat vault crypto (AES-256-GCM, PBKDF2-SHA-256; no post-quantum code; `chat/crypto.mjs`, `chat/vault/vault.mjs`, `chat/transfer/settings-transfer.mjs`) and is a future consumer of these profiles. I did not review that vault. I note only that it is NOT in `INVENTORY.md` (finding 17).
2. The plc team did not write the profile. I am independent of its author, not of the stake plc has in the outcome (a weak profile hurts plc as a consumer; a strict one may force plc rework).
3. No cryptography-audit credentials. Everything below is what an attentive engineer with test tooling could establish. Where I am unsure I say so.

Network use: only public downloads (npm registry tarballs of the four `@noble` packages; IETF/RFC texts; google/wycheproof; usnistgov/ACVP-Server at the pinned commit). No local data was sent anywhere.

---

## Findings (F1-F3 HIGH, then MEDIUM and LOW; F17 is MEDIUM and kept last because it concerns the inventory)

### F1. HIGH. Ed25519 verification is ZIP-215 (permissive), not RFC 8032 strict; undocumented; a small-order public key makes every record verify

Evidence:
- `profile.mjs:123` `safeEd` calls `ed25519.verify(sig, msg, pk)` with no options. `vendor/.../curves/ed25519.js:119` builds `ed25519` with `zip215: true`, so the default is ZIP-215: non-canonical encodings of `A` and `R` accepted (y up to 2^256), and the small-order check is skipped (`vendor/.../curves/abstract/edwards.js:~641` `if (!zip215 && A.isSmallOrder()) return false`).
- `PROFILE.md` says only "Ed25519 (RFC 8032)". It states no choice about cofactor, canonical encodings or small-order points.
- `probes/adv.mjs` A1/A1b: identity public key `01 00..00` with signature `R=identity, S=0` verifies the message "anything" with default options (`true`) and fails with `{zip215:false}` (`false`).
- `adv-output.txt` A2: through the profile itself, `P.verify({record, signatures:[{suite:'S1', kid:'issuer', sig:b64u(01 00..00)}]}, {keyOf: () => ({ed25519: <identity>})})` returns `{"ok":true,...}`. Nothing in the profile rejects such a key (there is no key-admission function).
- Not a flaw I found: S+L (non-canonical S) is rejected (B1), and appending a torsion element to a public key does not let the same signature verify (B3, because the challenge hash binds the key bytes). So there is no key-malleability, only small-order/non-canonical acceptance.

Exposure: needs an attacker-influenced key to reach `keyOf` (key registration is "N7/N8, not in this draft"). But the profile's stated purpose is to be the verifier others vendor (T1607), and the draft publishes a verify that treats the all-forgeable key as valid.

Requested change:
1. In `profile.mjs` pass `{zip215: false}` in `safeEd` (strict RFC 8032 decoding, rejects non-canonical `A`/`R`, rejects small-order `A`). Keep the cofactored equation (library) and say so.
2. Add `export function checkPublicKey(suite, pk)` that refuses wrong length, non-canonical, small-order, and (for L1) wrong ML-DSA length; call it in `verify` before use and say registries MUST call it on admission.
3. Write in `PROFILE.md` rule 1 or a new rule: "Ed25519: RFC 8032 section 5.1.7 cofactored verification, canonical encodings only, small-order public keys refused, S < L."
4. Add vectors (Wycheproof `eddsa_test.json` or the CCTV/Ed25519 edge-case set: non-canonical S, non-canonical R, small-order A and R, S=0) to `fixtures/` and `check.mjs`.

### F2. HIGH. `verify()` does not tie the signature to `record.kid`; any trusted key's signature makes any record "ok"

Evidence: `adv-output.txt` C2. Record `{kid:'issuer', ...}` signed by the unrelated trusted key `other` (entry `{kid:'other'}`) returns `{"ok":true, "kids":["other"]}` (G4 confirms). `verify` (`profile.mjs:104-119`) looks up the key by the entry's `kid`, never compares to `record.kid`, and the entry `kid` is not inside the signed bytes. `check.mjs` has no test that a record's own `kid` must be among the verified kids. The caller is expected to inspect `kids`; PROFILE.md does not say so, and every consumer that reads only `.ok` (the obvious use) accepts a record claiming to be from key X that key Y signed.

Requested change: make `record.kid` the issuer: `verify` MUST require an entry with `kid === record.kid` that verifies, else refuse `no-issuer-signature`; other entries are countersignatures reported separately (`{ok, id, issuer, countersigners}`). State this in rule 2 and add the test "record kid X signed only by trusted key Y is refused". If the intent is different (any trusted signer), say so in PROFILE.md and rename the field.

### F3. HIGH. No known-answer test pins any of this profile's own formats; 17 of 53 mutations of `profile.mjs` survive `check.mjs`

The 131 checks are strong on the primitives (the vectors are real, see section 5) but the profile's own wire/byte formats (signed bytes, domain prefix, ML-DSA context, HKDF info and labels, AAD layout, nonce derivation, record id) are covered only by round-trip tests, which any consistent change passes. A second implementation (listed as "not in this draft") could not be checked against this one, and an accidental change to a label would silently fork the format. See the mutation table; the survivors are M05-M08, M16, M23-M26, M32, M33, M36-M41.

Requested change: add to `fixtures/` and `check.mjs` deterministic known answers generated once from fixed seeds and committed: (a) the exact signed bytes (hex) for an S1 and an L1 record; the Ed25519 signature (deterministic); the ML-DSA-65 signature with `extraEntropy:false`; (b) `recordId` of a fixed record; (c) a K1 envelope from a fixed X-Wing seed and fixed encapsulation randomness (in a test-only module, see F7) with the intermediate HKDF output (key, nonce) and AAD bytes in hex; (d) `deriveSeed` outputs for fixed (root, purpose, kid). Then re-run the mutation set; every survivor listed above (except the two genuinely equivalent ones, M05/M06) should die. Have a second implementation (even a 100-line Python script with `cryptography` and an ML-DSA/ML-KEM package) reproduce them before calling the format stable.

### F4. MEDIUM. Nothing maps a record type to the minimum suite; S1 can mint any record type for 30 days

`PROPOSAL.md:195-196` says key sets, succession and revocation records, the discovery document, the binding log, endorsements and long invitations must be L. The profile has no such mapping: `verify`'s `accepted` is the whole policy and a caller using `['S1','L1']` for a key set accepts an Ed25519-only record (`check.mjs:57` itself uses `accepted:['S1','L1']`). An attacker able to forge Ed25519 (the reason L exists) can mint 30-day S1 key sets or revocations.

Requested change: add to the contract a normative table (type to minimum suite) and a `minSuite(type)` option or a required `policy` object in `verify`; refuse an S1 record whose type is listed as L-only. Test: "S1-signed key-set type refused when the verifier lists S1".

### F5. MEDIUM. A record's signatures array is unauthenticated: one appended junk entry invalidates a valid record, and entry count is unbounded

Evidence: `adv-output.txt` C3: valid S1 record plus one appended `{suite:'S1',kid:'issuer',sig:<64 zero bytes>}` is refused `bad-signature`. C4: 300 duplicated valid L1 entries take 845 ms to verify (about 2.8 ms each, loaded box; 10 000 entries is about 28 s of CPU for a 1-2 MB message). Design is "strict: any malformed entry refuses the whole record" (PROFILE.md rule 6).

Requested change: cap entries (for example 8), refuse duplicate `(suite,kid)` pairs, verify each distinct `(kid,suite)` once, cap the signed-record byte size before parsing (F11), and decide explicitly whether a failing non-issuer countersignature should invalidate the record (recommended: ignore non-issuer entries that fail, report them). Document the choice.

### F6. MEDIUM. K1 has an optional empty AAD and no sender authentication; the envelope carries no purpose binding by default

Evidence: `profile.mjs:138,141` `aad = new Uint8Array(0)` default. The AAD binds only `suite` and `rkid`. A K1 envelope sealed for purpose A opens under purpose B in the same recipient context unless the caller supplies distinguishing AAD. Anyone with the recipient public key can create envelopes (anonymous sealing); PROFILE.md does not say K1 gives no sender authenticity.

Requested change: make a non-empty `context` string a required parameter of `seal`/`open` (placed in the AAD, length-prefixed), say in PROFILE.md that K1 is anonymous sealing (sender authenticity needs an L1/S1 signature over the envelope or an inner signed record), and that replay of an envelope is not prevented.

### F7. MEDIUM. A nonce/key-reuse path is exported from the production module

Evidence: `profile.mjs:140` `export const _sealWithRandomnessForTests`. With the same `msg32` it yields the same X-Wing ciphertext, shared secret, AES key and nonce for different plaintexts (`adv-output.txt` H2: `same enc=true`), i.e. AES-GCM key+nonce reuse. The comment says "never use it on real data"; the export is still reachable by any consumer that vendors `profile.mjs`.

Requested change: move it to a test-only file not shipped in the vendored package (or make `sealWith` private and give `check.mjs` its own copy), and add a check that `profile.mjs` exports no name starting with `_`.

### F8. MEDIUM. All of Ed25519, X25519, AES-GCM and HKDF run in `@noble` JavaScript even though WebCrypto offers them; the WebCrypto probe gates nothing

Evidence: `grep subtle profile.mjs` = nothing. `PROFILE.md` documents that Node 22 and Chromium 151 have Ed25519, X25519, AES-GCM, HKDF (author's probe, not reproduced by me). `@noble/ciphers` README: AES uses T-tables that leak cache timing; `@noble/post-quantum` README: ML-DSA signing has secret-dependent rejection loops and early exits; no constant-time claim; `@noble/curves`: field operations not constant-time (BigInt). Exposure by operation:
- verify (all suites): public inputs only; timing irrelevant to secrecy.
- S1/L1 sign: Ed25519 and ML-DSA secret-dependent timing. Low in a Worker (frozen timers, isolates), not zero in a browser tab with a high-resolution timer or shared hardware.
- K1 open (browser): ML-KEM decaps, X25519 scalar multiplication (BigInt) and AES T-table decryption all handle secrets in JS; this is the browser-side operation most exposed.
- K1 seal: ephemeral secrets only; lower.

Requested change: (1) PROFILE.md gains the table above ("what is exposed, where"); (2) where WebCrypto has the primitive (AES-GCM decrypt/encrypt with the derived key and nonce, Ed25519 sign), the reference allows or prefers it, with identical bytes proven by the same known answers; the PQ and X-Wing parts stay JS and are declared "not side-channel hardened"; (3) say signing keys for L1 should be used from server or isolated contexts until a hardened implementation exists.

### F9. MEDIUM. Library maturity: pre-1.0, unaudited, and the X-Wing code sits in a file whose header calls it "flawed and likely redundant"

Evidence: `@noble/post-quantum` 0.7.1 (README: "has not been independently audited yet"; self-audited at 0.6.1; 0.7.0 and 0.7.1 are later, 2026-08-09 and 2026-08-27). `vendor/.../post-quantum/hybrid.js` lines 1-5: "The current implementation is flawed and likely redundant." The combiner itself is exactly the draft-11 one (`SHA3-256(ss_ML-KEM || ss_X25519 || ct_X25519 || pk_X25519 || "\.//^\")`, hybrid.js:713) and matches all three draft vectors; I verified that all five combiner mutations (zero either shared secret, drop `ct_X`, drop `pk_X`, change the label) are killed by the vectors (`vendor-mutation.txt`).

Requested change: keep the pin; record these facts in PROFILE.md "Library choice"; add an upgrade gate (any version bump reruns all fixtures plus the new KATs of F3); plan the second implementation as a precondition for leaving draft. Not a reason to reject the draft.

### F10. MEDIUM. No strict parser for signed text; canonicalization has edge cases

The profile canonicalizes JS objects; the wire step is unspecified. `JSON.parse` keeps the last duplicate key (`adv-output.txt` E4: `{"a":1,"a":2}` canonicalizes to `{"a":2}`), so a second parser that keeps the first would verify different content under the same signature. Also:
- E1: `canonical([ , 1])` returns `[,1]` (invalid JSON; sparse arrays not refused); E6: extra named properties on an array are silently dropped.
- E2: depth 20 000 raises a raw `RangeError` (not a `ProfileError`); no depth or size cap anywhere (E11: 10 MB record signs in 324 ms).
- E5: an accessor property can return different values per read, so `checkRecord`, `canonicalBytes` in `verify` can disagree with each other (TOCTOU for hostile in-process objects).
- E3: own `__proto__` key is canonicalized as an ordinary key (acceptable, but untested).
- E9: only L1 limits `type` length (ML-DSA context 255 bytes); S1 accepts any length and any characters (including NUL).
- NFC/NFD strings stay distinct (E7), which is correct for RFC 8785 but should be stated.

Requested change: add `parseSigned(text)` (reject duplicate keys, depth over 32, text over a stated byte limit, BOM, and `__proto__`), have `canonical` refuse holes, accessors and extra array properties, wrap recursion errors as `ProfileError('canonical')`, restrict `type` to `[a-z0-9/._-]{1,128}`, and add tests for each.

### F11. LOW. `verify()` ignores unvalidated `skew`: NaN and Infinity disable the time window

Evidence: `adv-output.txt` D1/D2: `now = created + 10 000 000`, `skew: NaN` and `skew: Infinity` both return `ok:true` for a record that expired 10 000 000 s earlier. `skew` is verifier-supplied, so this is a footgun, not an attack. Also `now` unit (seconds) is only implied.

Requested change: require `Number.isSafeInteger(skew) && skew >= 0 && skew <= 300` (state the cap), reject otherwise; tests for NaN, Infinity, negative, and a missing `now` (mutation M41 survives).

### F12. LOW. `open()` lets raw library errors escape and distinguishes failure stages

Evidence: `adv2-output.txt` J3: an all-zero X25519 half of `enc` throws `Error: invalid private or public key received` (raw, not a `ProfileError`), because `xwing.decapsulate` is outside the `try` (`profile.mjs:147`). J5: stage codes `suite-refused, wrong-recipient, length, open-failed`. All distinctions are on public data (envelope shape, attacker-chosen point), so I found no secret-dependent oracle, and ML-KEM implicit rejection reaches the same `open-failed` as a tag failure (H10). The worry is only API hygiene (a consumer that catches `ProfileError` misses the raw one).

Requested change: wrap decapsulation and AEAD in one `try` and map every failure after the structural checks to `open-failed`; keep the structural codes.

### F13. LOW. `verify()` error text names the failed L1 component; normative hedged/deterministic policy missing; replay not addressed

- `profile.mjs:116` appends `ed25519` or `mldsa65` to the error. Both components are computed before the AND (no short-circuit: `okEd` and `okMl` are both evaluated first, which I confirmed by reading and by M01-M03), so there is no timing difference between "Ed25519 failed" and "ML-DSA failed" beyond the work already done. The message is diagnostic only; drop it from anything returned to an unauthenticated peer.
- ML-DSA: `PROFILE.md` says "library default, randomized"; I confirmed signatures differ between calls (H12, hedged). FIPS 204 allows both. Make hedged normative, and state that verification never depends on it.
- Replay: a signed record is valid wherever and as often as presented until `expires`; there is no `aud` or `jti` in the envelope. The profile should say that audience and uniqueness belong in the record body per type, and the verifier must enforce them.

### F14. LOW. Size and memory limits

K1 allows 64 MiB per envelope in one JS call; 8 MiB took 539 ms on this loaded host (H17), so 64 MiB blocks a browser main thread for seconds and holds several copies in memory. No limit on `record` size. Request: lower the single-shot cap (for example 1 MiB) or define a chunked profile K1-stream; state record size limits (F10).

### F15. LOW. Vendoring hygiene

- Verified byte-identical: all 73 vendored files (post-quantum 12, curves 26, ciphers 13, hashes 22) are byte-identical to the files in the registry tarballs I downloaded (`up/`, `vendor-compare.txt`: no differing file, no extra file; upstream files not vendored are only `.d.ts`, `.d.ts.map` and `src/` TypeScript). The registry `dist.integrity` of all four tarballs equals the values in `PROVENANCE.md`; 0.7.1 carries a SLSA provenance attestation. Licences: MIT in all four, `LICENSE` kept.
- No network or dynamic code at import: no `fetch`, `XMLHttpRequest`, `eval`, `new Function`, `child_process` or `process.env` in the vendored tree; only `crypto.getRandomValues` (`hashes/utils.js:659`, throws if absent, no fallback); no `Math.random` in the vendored tree or `profile.mjs`.
- Weaknesses: unused modules are shipped (`curves/webcrypto.js`, `post-quantum/webcrypto.js`, `falcon.js`, `slh-dsa.js`, `hashes/argon2.js`, `eskdf.js` and others), which widens what must be trusted and audited; the `FILES.sha256` hash is recorded on the board, not in the repository, and `check.mjs` does not verify it; there is no lockfile or script that re-derives the vendored tree from the registry. Request: tree-shake to the used modules or document why not; add `verify-vendor.mjs` that compares per-file sha256 against the upstream tarball (listing the tarball integrity) and have `check.mjs` call it; put the `FILES.sha256` digest in `PROVENANCE.md`.

### F16. LOW. Test-vector coverage gaps (the vectors present are genuine; see section 5)

Missing or unused: no Ed25519 edge-case vectors (F1); `fixtures/mlkem768.json` carries `encapsulationKeyCheck` (10 cases) that `check.mjs` never reads (I confirmed the library rejects a non-reduced ek at `seal`, J1 `wrong publicKey modulus`, and an all-zero X25519 half, J2, but no check pins it); ML-DSA hedged signing and the full 15 deterministic sigGen cases are not used (4 of 15); Wycheproof AES-GCM 28 of 66 matching cases (all 28 match upstream); X-Wing only the 3 draft vectors (the draft's own appendix says the vectors are to be replaced). Request: wire `encapsulationKeyCheck` into `check.mjs`, add all deterministic sigGen cases, and a negative test that `seal` refuses a non-reduced ek and a low-order X25519 key through the profile API.

### F17. MEDIUM. `INVENTORY.md` is incomplete for the repository it names, and out of scope for the programme

`INVENTORY.md` says "Platform source" but searched only `foundation/`. Platform itself has more (section 6): `contracts/authority` (Ed25519 signed lookup answers and fences, WebCrypto), `contracts/invitation` (Ed25519-signed capability), `contracts/relay/0.1.0-draft.1/token.mjs` (Ed25519 token via `node:crypto`), `contracts/claim-record-second-validator` (`cpk:ed25519` attribution signatures, a hand-written Ed25519 verification in `validate2.mjs:~421`), `contracts/session/browser.mjs` (WebCrypto Ed25519), `foundation/recovery/build-kit.py` (sha256/sha512/sha1). The inventory's own "unknown: any signed record issued today with a lifetime over 30 days" is therefore unanswerable from it; claim records and invitations are the obvious candidates. Other programme repositories are not covered at all. Request: widen the grep to every tracked source file (not `foundation/` only), add the rows in section 6, and for every signed artefact record the lifetime and the target suite.

---

## Per-profile design notes (what was checked and found sound)

**S1 (Ed25519).** Sound apart from F1, F2, F4. Verified: S >= L rejected (B1); the signed bytes are `"cosmoshot/sign/v1\0S1\0" + type + "\0" + canonical(record)`; the record body carries `type, suite, kid, created, expires`, so type, suite, key id and lifetime are all signed; relabelling L1 as S1 fails (domain and body both change; `check.mjs:68`, probe F4). Domain prefix mutations M05/M06 (drop suite or type from the prefix) survive but are equivalent in effect because both fields are also inside the signed body; the prefix is defence in depth, which is acceptable, but then no test pins it (F3). S1 lifetime is checked from signer-asserted `created/expires`; a verifier needing a real 30-day bound must also bound `created` against its own clock (it can: `now`, `skew`).

**L1 (Ed25519 AND ML-DSA-65).** True AND: both components are computed, then `if (!okEd || !okMl)` refuses; a missing component is refused as `missing-component`; a spliced half from another key fails (probe F2). ML-DSA is pure (FIPS 204 external, not pre-hash, `ml_dsa65.sign(body, sk, {context})`; the library's `externalMu` option is not used), context `cosmoshot/L1/<type>` (max 255 bytes, enforced), message `canonical(record)` which contains `suite`, `type`, `kid`, `created`, `expires`. Hedged signing is the default and was observed. The two components sign different byte strings (Ed25519 over prefix + body, ML-DSA over body with a context); this is fine for an AND combiner. Algorithm ids are bound: `suite` is inside the body; `ed25519`/`mldsa65` are fixed names of the L1 suite. Downgrade resistance holds in the sense the tests show: an attacker cannot present an L1 record with only one component and be accepted (`check.mjs:64-65`); a verifier whose list has only L1 refuses S1 (`:69`). The residual downgrade is policy (F4: the list the verifier passes).

**K1 (X-Wing, HKDF-SHA-256, AES-256-GCM).** The X-Wing combiner and the vectors are the draft-11 ones (section 5). Key and nonce come from `HKDF-SHA-256(ss, salt=none, info="cosmoshot/K1/aead\0"+rkid, 44 bytes)`; ss is fresh per envelope, so nonce reuse cannot occur unless the RNG repeats (then the same X-Wing ciphertext would repeat too and reveal it) or the test hook is used (F7). No salt is fine for HKDF with a uniformly random 32-byte ss. AAD = `"cosmoshot/K1/aad\0" || canonical({suite:'K1', rkid}) || 0x00 || callerAad` with the unbounded part last: unambiguous. `enc` is not in the AAD or HKDF info; X-Wing's own combiner already binds `ct_X25519` and `pk_X25519`, and ML-KEM uses implicit rejection, so tampering `enc` changes `ss` and the tag fails (H10, J-tests). Key commitment: AES-GCM is not key-committing, but with a single recipient who alone holds the decapsulation key and a fresh key per envelope there is no multi-key or password-guessing setting in which a key-commitment attack applies (the partitioning-oracle and invisible-salamander settings need an attacker who can produce or choose several keys). It becomes relevant if envelopes ever get several recipients, or are used for abuse reporting or message franking: say so in PROFILE.md (the envelope would then need an HKDF-derived commitment tag, or a committing AEAD). The proposal (`PROPOSAL.md:197`) allows ChaCha20-Poly1305; only AES-GCM is implemented, fine.

**Randomness and nonces.** Browser `crypto.getRandomValues` and Node's global `crypto` (via noble `randomBytes`; no fallback, throws when absent); no `Math.random`; no deterministic seed reachable from production paths except the optional `seeds` and `seed` parameters of `signingKeys`/`sealingKeys` (needed for derivation) and the test hook (F7). `deriveSeed` uses `HKDF(root, salt=none, info=label||0||kid)` with distinct per-purpose labels (and `authenticate` refused); `kid` is not length-prefixed but follows a fixed label, so no ambiguity. Zeroization: JS cannot guarantee it; the code returns copies (`okm.slice`), never wipes `okm`, `key`, `sharedSecret`, and keeps secret keys as ordinary `Uint8Array`; state this as a limit.

---

## Mutation testing (53 mutations of `profile.mjs` plus 5 of the vendored combiner; `probes/mutate.py`, `probes/vendor_mut.py`)

Each row changes one thing in a scratch copy and reruns the unmodified `check.mjs`. "killed" = at least one check fails. M51 was a no-op placeholder and is not counted; M55 was replaced by V1-V5.

| id | mutation | result |
|---|---|---|
| M01 | L1: drop the ML-DSA check (Ed25519-only accepted) | killed |
| M02 | L1: AND replaced by OR | killed |
| M03 | L1: drop the Ed25519 check (ML-DSA-only accepted) | killed |
| M04 | domain prefix removed entirely (sign and verify) | killed |
| M05 | domain prefix without the record type | **SURVIVED** (equivalent in effect: type is in the body; but no test pins the prefix) |
| M06 | domain prefix without the suite | **SURVIVED** (as M05) |
| M07 | ML-DSA context empty | **SURVIVED** |
| M08 | ML-DSA context without the record type | **SURVIVED** |
| M09 | signed bytes = plain `JSON.stringify` (no canonicalization) | killed |
| M10 | canonical: keys not sorted | killed |
| M11 | base64url: non-canonical trailing bits accepted | killed |
| M12 | verify ignores expiry | killed |
| M13 | verify ignores not-yet-valid | killed |
| M14 | expiry boundary `>=` to `>` | killed |
| M15 | S1 30-day limit removed | killed |
| M16 | S1 30-day limit `>` to `>=` (off by one) | **SURVIVED** |
| M17 | verify ignores the verifier's accepted list for the record suite | killed |
| M18 | entries of another suite are tried instead of ignored | killed |
| M19 | no verifying entry still returns ok | killed |
| M20 | record may embed a `signatures` member | killed |
| M21 | unknown envelope members allowed in verify | killed |
| M22 | extra members in a signature entry allowed | killed |
| M23 | K1 nonce fixed to zero (key still fresh) | **SURVIVED** |
| M24 | K1 wrong HKDF label | **SURVIVED** |
| M25 | K1 HKDF info without the recipient key id | **SURVIVED** |
| M26 | K1 AAD without suite and rkid | **SURVIVED** |
| M27 | K1 AAD without caller aad | killed |
| M28 | K1 minimum ciphertext length relaxed | killed |
| M29 | K1 `enc` length not enforced | killed |
| M30 | K1 open ignores the accepted list | killed |
| M31 | K1 open ignores `rkid` | killed |
| M32 | K1 64 MiB seal limit removed | **SURVIVED** |
| M33 | K1 64 MiB open limit removed | **SURVIVED** |
| M34 | `deriveSeed` ignores `kid` | killed |
| M35 | `deriveSeed` one label for all purposes | killed |
| M36 | `deriveSeed` accepts a root that is not 32 bytes | **SURVIVED** |
| M37 | `recordId` prefix `sha256:` changed | **SURVIVED** |
| M38 | `recordId` hashes empty input (every id identical) | **SURVIVED** |
| M39 | `expires == created` allowed | **SURVIVED** |
| M40 | negative `created` allowed | **SURVIVED** |
| M41 | `now` not required (time window silently disabled) | **SURVIVED** |
| M42 | `skew` default Infinity | killed |
| M43 | unknown key skipped instead of refused | killed |
| M44 | L1 ML-DSA public-key length check removed | killed |
| M45 | canonical: lone-surrogate check on strings removed | killed |
| M46 | canonical: lone-surrogate check on keys removed | killed |
| M47 | canonical: prototype check removed | killed |
| M48 | canonical: `-0` serialised as `-0` | killed |
| M49 | S1 verify also accepts a bare signature over the body | killed |
| M50 | L1 Ed25519 half verified over the bare body | killed |
| M52 | K1 encapsulation randomness always fixed | killed |
| M53 | K1 AES key = shared secret directly, zero nonce (no HKDF) | killed |
| M54 | L1 `sig` object accepts extra members | killed |
| V1 | vendored X-Wing: X25519 shared secret zeroed (skip the X25519 component) | killed (X-Wing vectors) |
| V2 | vendored X-Wing: ML-KEM shared secret zeroed | killed |
| V3 | vendored X-Wing: combiner drops `ct_X25519` | killed |
| V4 | vendored X-Wing: combiner drops `pk_X25519` | killed |
| V5 | vendored X-Wing: wrong label | killed |

Totals: 53 profile mutations, 36 killed, 17 survived (M05-M08, M16, M23-M26, M32, M33, M36-M41); 5 of 5 vendored-combiner mutations killed. M05, M06, M23 and M25 are security-equivalent (a second field or a fresh key covers the property) and are listed because nothing pins the exact bytes (F3). The others are real test gaps with these proposed tests:

- M07/M08: known-answer ML-DSA signature with the profile context, and "an L1 signature made with a different context or type is refused".
- M16: record with `expires - created == 30*86400` accepted and `+1` refused.
- M24-M26: K1 known-answer envelope (F3).
- M32/M33: seal of `MAX+1` bytes refused (the 64 MiB test is cheap with a `Uint8Array` view); open of an oversized `ct` refused before decapsulation.
- M36: `deriveSeed` with a 31- and 33-byte root refused (the check exists; no test).
- M37/M38: `recordId` known answer (`recordId({a:1})` is `sha256:015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862` in the pinned code; pin it) and "different records have different ids".
- M39/M40: `expires == created` and negative `created` refused.
- M41: `verify` without `now` refused.

---

## Section 5 evidence: vectors against the public sources

Downloads compared (all reachable): see `ref/`.
- Wycheproof AES-GCM (`google/wycheproof` main, `testvectors_v1/aes_gcm_test.json`): the fixture holds 28 cases (12 valid, 16 invalid), all 256-bit key / 96-bit IV / 128-bit tag; all 28 match upstream byte for byte (key, iv, aad, msg, ct, tag, result). Upstream has 66 such cases; the subset is the author's selection.
- X-Wing draft 11 (`draft-connolly-cfrg-xwing-kem-11.txt`): all 3 vectors (seed, sk, pk, eseed, ct, ss) appear in the draft text. `datatracker` reports rev 11 as current (expires 2027-03-27, not an RFC). The draft's table of contents still says "Appendix C. Test vectors # TODO: replace with test vectors that re-use ...", so the vectors are acknowledged as provisional by the authors.
- RFC 8032 section 7.1: all five vectors (1, 2, 3, 1024, SHA(abc)) appear in the RFC (the 1024-byte message matched after stripping page furniture). RFC 7748 vectors and the Diffie-Hellman example: all values present. RFC 5869 test cases 1-3: present. RFC 8785: the string and sorting samples present; the number samples are intentionally excluded (integers only).
- NIST ACVP (`usnistgov/ACVP-Server` at commit `975de31e...` as stated in `PROVENANCE.md`): every field of every ML-KEM keyGen (6), encapsulation (6), decapsulation (10) and ML-DSA keyGen (6), sigGen deterministic external pure (4), sigVer external pure (15; 3 valid, 12 invalid) case in the fixtures occurs in the upstream `internalProjection.json` files (0 missing fields). Upstream has the same 15 sigVer cases for ML-DSA-65 external pure; sigGen deterministic upstream has 15, the fixture 4.
- Negative controls in `check.mjs`: genuine and plentiful (16 Wycheproof invalid, 12 ACVP invalid sigVer, tamper, truncation, wrong key, downgrade). The weakness is the profile's own formats (F3).
- Run limits: I could not verify the fixture selection rule ("regenerate by the same selection") because no generator script is published; I verified content, not the selection procedure.

## Section 6: independent inventory grep

Method: `git grep` over tracked `*.mjs *.js *.ts *.py *.html *.sh *.go *.tsx` in each repository under `/cosmoshot`, excluding `node_modules`, `vendor`, `dist` and fixtures (patterns: createHash/Hmac/Cipheriv, subtle.*, AES-GCM, PBKDF2, scrypt, argon2, bcrypt, RS256/ES256/EdDSA, Ed25519, X25519, ECDSA, RSASSA, jose/jsonwebtoken, nacl, cryptography, randomBytes, getRandomValues, randomUUID, Math.random). This is a grep, like the author's: it will miss dynamic or shell-based use. The author's entries I could check exist as stated (accounts.mjs imports `@simplewebauthn/server`; `probe.mjs:41-43` RSASSA-PKCS1-v1_5; `randomUUID` in storage, usage, old-proof; `delegation-proof.mjs` HMAC-SHA-256). The platform-wide count of files with a cryptographic hit is far larger than the inventory's nine rows (tests and research included).

Uses NOT in `INVENTORY.md` (non-test source):

| repository | where | what |
|---|---|---|
| platform | `contracts/authority/0.1.0-draft.1/authority.mjs:18-20` | Ed25519 sign/verify of lookup answers and fences (WebCrypto) |
| platform | `contracts/invitation/0.1.0-draft.1/invitation.mjs:21-24` | Ed25519-signed invitation capability |
| platform | `contracts/relay/0.1.0-draft.1/token.mjs` | `v1.<claims>.<sig>` Ed25519 token, `node:crypto` `generateKeyPairSync` |
| platform | `contracts/claim-record-second-validator/validate.mjs`, `validate2.mjs:~421` | `cpk:ed25519` attribution signatures; a hand-written Ed25519 check with SHA-512 and BigInt |
| platform | `contracts/session/0.1.0-draft.1/browser.mjs` | WebCrypto Ed25519 holder keys, `getRandomValues` challenges |
| platform | `foundation/recovery/build-kit.py`, `foundation/tools/*` | sha256 / sha512 / sha1 digests; `transfers-remote.mjs` sha256 |
| aiofourown | `services/src/auth.mjs`, `export/emma-feedback/src/access.mjs`, `tools/private-services/template/worker.js` | RS256 (RSASSA-PKCS1-v1_5) verification of Cloudflare Access JWTs |
| aiofourown | `services/src/relay-token.mjs` | Ed25519 (`pkcs8`) token signing and HMAC-SHA-256 subject derivation |
| aiofourown | `services/src/person-chat.mjs` | HMAC-SHA-256 |
| aiofourown | `services/src/feedback-self.mjs`, `tools/emma_access_phrase.py` | PBKDF2-SHA-256, 100 000 iterations, one server-wide salt |
| infra | `cloudflare/probe/worker.mjs` | RS256 JWT verification |
| tools | `ops/cdn_core.py:385-387` | HMAC-SHA-256 (request signing) |
| tools | `coord/delegation.py:34` | HMAC-SHA-256 delegation signature |
| emma-server | `person.mjs:6,15` | HMAC-SHA-256 (`createHmac`), `timingSafeEqual` |
| cosmogenitor | `site/src/core/workflow-runner.mjs`, `workflow-run-store.mjs` | a hash-derived "createSignature" (a digest, not a signature; no crypto primitive other than the hash; listed for completeness) |
| **privatelocalchat** | `chat/crypto.mjs`, `chat/vault/vault.mjs`, `chat/transfer/settings-transfer.mjs` | PBKDF2-SHA-256 (600 000 iterations in settings transfer) to AES-256-GCM, WebCrypto; written by the plc team (conflict, not reviewed here) |

No hits in model-runtime, sonalon, cyberplanetary, connection-registry or ui-core for the strong patterns (hash and random use only). `cyberplanetary-operations` hits are evidence scripts, not product code. `Math.random` in platform appears only in non-secret places (`connections/*/file-store.mjs` temp names, backoff, tests).

Consequence for the profile: S1 is already instantiated three times in platform contracts (authority, invitation, relay token), each with its own signed-bytes format and none with the profile's envelope, and RS256/HMAC/PBKDF2 uses elsewhere are outside any profile; the "classical, keep" verdicts in `INVENTORY.md` do not cover them (F17).

## Section 7: claims versus reality

| claim (source) | status |
|---|---|
| Commit 6dece47 on origin/main; folder pins; 88 files (board, FILES.sha256) | verified (commit object exists; 88 of 88 hash OK; file set equals pinned set) |
| `check.mjs` 131 passed 0 failed | verified (Node 20.19.6, not 22.22.2) |
| Vectors are NIST ACVP ML-KEM/ML-DSA, RFC 8032/7748/5869/8785, X-Wing draft 11, Wycheproof AES-GCM | verified as to content (sections above); selection procedure not verifiable |
| Vendored `@noble` libraries unmodified; versions 0.7.1 / 2.4.0 x3; integrity values | verified byte-identical to registry tarballs; integrity values match the registry |
| MIT licence | verified |
| "pure JavaScript ... run unchanged in Workers, Node and browsers" | not verified (Node 20 only; no Workers run; no browser run of `check.mjs`; the author also says it was not run in a browser) |
| Node 22.22.2 and Chromium 151 WebCrypto have Ed25519, X25519, AES-GCM, HKDF, SHA-256 but no ML-KEM, ML-DSA | not verified (I did not run Chromium; Node 22 not available). The probe script exists and reads correctly |
| Safari, iPhone, Firefox, WebKit not tested | confirmed as a stated limit; not tested by me either |
| "no downgrade: relabelling an L1 record as S1 fails" | verified (test and probe) |
| "BOTH must verify" for L1 | verified (code, tests, mutations M01-M03 killed, splice probe) |
| "strict parsing: base64url canonical; unknown members, malformed entries, wrong lengths refuse the whole record" | verified for the listed cases; duplicate keys and depth are not covered (F10) |
| "domain separation: the type and suite are inside the signed bytes or the context" | verified (inside the body and the Ed25519 prefix, and the ML-DSA context); the prefix and context are unpinned by tests (F3) |
| "the passkey is never derived" | verified (`deriveSeed('authenticate')` refused) |
| "the nonce comes from the fresh shared secret ... so there is no nonce to reuse" | verified in code; broken by the exported test hook (F7) |
| "Max 64 MiB per envelope" | verified for seal (H16); untested in `check.mjs` (M32, M33) |
| "the verifier never reads a clock" | verified (no `Date` in `profile.mjs`) |
| "ML-DSA hedged-versus-deterministic policy: library default, randomized" | verified (signatures differ) |
| "vendored @noble/post-quantum is not independently audited and not constant-time" | verified from its README (and the hybrid.js header, F9) |
| "INVENTORY.md is by grep only" | true; and incomplete (F17) |
| "Ed25519 (RFC 8032)" (PROFILE.md table) | misleading: the verifier is the ZIP-215 variant (F1) |
| "X-Wing draft version 11, not an RFC" | verified (datatracker rev 11, current) |
| Task card T1602 done criteria: "known-answer, downgrade, malformed-key, nonce and combiner tests pass" | known-answer: primitives yes, profile formats no (F3); downgrade yes; malformed-key partly (no small-order/non-canonical key tests, F1); nonce yes only for freshness (no pinned derivation); combiner yes (vector-killed mutants) |
| "WebCrypto support verified or its absence documented" | documented for PQ; the profile does not use WebCrypto for anything (F8) |

## Section 8: not covered, and what a reader may conclude

Not done by this review: no Safari, iPhone, Firefox or WebKit run; no Chromium run and no browser run of `check.mjs`; no Cloudflare Workers run; no Node 22 run (Node 20.19.6 only); no side-channel or timing measurement (statements about constant-time come from the library READMEs and code reading); no fault-injection; no formal proof or model; no review of `@noble` source beyond the parts cited (combiner, Ed25519 verify path, AES tag compare, ML-KEM implicit rejection structure, RNG source); no independent reimplementation (I wrote probes, not a second implementation); no review of PLC's own vault, and the plc stake is a conflict; the selection procedure for fixtures was not reproduced; the ACVP comparison used the public files at the author's commit only; I did not test mixed or hostile `keyOf` implementations beyond the cases listed; the key-registry, rotation and revocation records the profile defers (N7/N8) are not reviewed because they do not exist yet.

A reader MAY conclude: the draft composes known-good primitives correctly as to the construction pieces I could check against the public specs and vectors; the vendored code is exactly what the registry published; the AND rule and the explicit suite handling resist the obvious one-component and relabel attacks in the tests that exist; the combiner matches X-Wing draft 11.

A reader MAY NOT conclude: that the profile is secure, certified or audited; that its byte formats are frozen or interoperable (no known answers, F3); that Ed25519 verification is strict (it is not, F1); that `verify()` authenticates the issuer named in the record (it does not, F2); that the libraries are constant-time or side-channel resistant; that X-Wing is final (it is an expiring individual-submission draft); that the inventory is complete (F17).

---

## Verdicts

| part | verdict | exact fixes |
|---|---|---|
| S1 (Ed25519) | **ACCEPTABLE AFTER FIXES** | F1 (strict verify, key admission, state the mode, edge-case vectors), F2 (issuer binding), F4 (type to minimum-suite), F11 (skew validation) |
| L1 (Ed25519 AND ML-DSA-65) | **ACCEPTABLE AFTER FIXES** | F2, F4, F3 (known-answer signature and context test; M07, M08), F13 (normative hedged signing, no component name in outward errors) |
| K1 (X-Wing, HKDF-SHA-256, AES-256-GCM) | **ACCEPTABLE AFTER FIXES** | F6 (mandatory context in AAD, state anonymous sealing and key-commitment limits), F7 (remove the test hook from the production module), F3 (known-answer envelope; M24-M26), F12 (uniform failure mapping), F14 (size cap) |
| signed-record envelope (canonicalization, parsing, versioning) | **ACCEPTABLE AFTER FIXES** | F5 (entry cap, duplicates, unauthenticated array), F10 (strict text parser, depth and size caps, hole and accessor refusal, type charset), F3 (`recordId` known answer; M37, M38) |
| library choice and vendoring | **ACCEPTABLE AS DRAFT** | F9 (record the risks, upgrade gate), F15 (verify-vendor script, unused modules), F8 (exposure table; prefer WebCrypto AES-GCM where available); not acceptable for production reliance until a second implementation and an independent audit exist |
| INVENTORY.md | **NOT ACCEPTABLE** as an inventory of "Platform source"; acceptable as a first partial list | F17 (search all tracked source, add the platform contract rows and the other repositories, record lifetimes and target suite per signed artefact) |

Overall: the draft is a sound, honest, well-tested starting point for primitives and does not hide its limits, but it should not be pinned as the programme's format until F1, F2, F3 and F17 are fixed and the re-run shows the survivors killed. A later change to T1602 needs a new review card, as the card says.

## Checked by the plc team before delivery (2026-11-30)

The plc team reproduced, on its own export of platform commit 6dece47 (PROFILE.md sha256 starts a93c488a, FILES.sha256 lists 88 files) with the reviewer's probe `adv.mjs` on Node 20.19.6: **F1** (a small-order Ed25519 public key verifies an arbitrary message with default options and through the profile's own `verify`: `ok:true`; it fails with `zip215:false`), **F2** (a record whose `kid` is `issuer`, signed only by another trusted key, returns `ok:true` with `kids:["other"]`), and **F7** (`_sealWithRandomnessForTests` is exported from `profile.mjs`, line 140). The other findings rest on the reviewer's evidence in `/var/lib/cosmoshot/plc-t1606/` (probes, mutation results, upstream comparison). This is a programme-internal independent review, not a certification and not an external audit. A later change to T1602 needs a new review card.
