# Independent re-review of the programme cryptography profile draft.2 (T1642)

**Status.** A PROGRAMME-INTERNAL independent re-review: careful read, design and parameter check, adversarial probing and mutation testing. It is NOT a certification and NOT an external cryptographic audit. The reviewer is an AI agent with no cryptography-audit credentials.

| item | value |
|---|---|
| Target | `/cosmoshot/platform` commit `9e666283d9c58e173527a9a396bd0a6596da3e6b` (object type `commit`, verified), folder `contracts/crypto-profile/0.1.0-draft.2/` |
| Export | `git archive 9e666283 contracts/crypto-profile` into `/var/lib/cosmoshot/plc-t1642/src/` (nothing written in `/cosmoshot/platform` or `/cosmoshot/privatelocalchat`) |
| Pins verified | sha256 equals PIN.md for FILES.sha256 `19e7cd93...`, vendor-manifest.json `eb2cfd60...`, PROFILE.md `ed6e310d...`, INVENTORY.md `c3266b4b...`, DISPOSITION.md `a1544483...`, profile.mjs `28f3b3de...`, fixtures/kat.json `fc221c15...`. `sha256sum -c FILES.sha256`: 0 failures (68 files). Tree has 70 files = 68 + FILES.sha256 + PIN.md. |
| draft.1 untouched | `git diff 6dece47 9e666283 -- contracts/crypto-profile/0.1.0-draft.1` is empty |
| Checks | `node check.mjs` 406 passed, 0 failed; `verify-vendor.mjs` offline OK and `--registry` OK; `/usr/bin/python3 -I second-impl/check_kat.py` 20 passed, 0 failed. Node v20.19.6 only (no Node 22 on this box). |
| Date / reviewer | 2026-11-30, Claude (AI) acting for the plc team (card T1642) |
| Evidence | `/var/lib/cosmoshot/plc-t1642/`: `tools/` (probe2.mjs, probe3.mjs, probe4.mjs, my_mutate.py, platform_mutate.py, orig_mutate.py, vendorcmp.py, pycanon.py, inv*.sh), `out/` (all outputs), `up/` (public npm tarballs), `SHA256SUMS` |

## Conflicts (read first)

1. The plc team wrote PLC's own vault crypto (AES-256-GCM, PBKDF2-SHA-256, WebCrypto, no post-quantum code) and is a future consumer of these profiles. I did not review that vault.
2. The plc team did not write the profile.
3. **This is a re-review of fixes to findings the plc team raised.** The reviewer is therefore invested in those findings being fixed and in having been right about them. To counter confirmation bias I spent the effort on things the fixes might have broken (cross-draft behaviour, new API surface, my own mutants of the new code, differential tests) and I report every survivor, including the ones where I judge the risk small.
4. No cryptography-audit credentials; where unsure I say so.

Network use: only `npm pack` of the four public `@noble` packages and Platform's own `verify-vendor.mjs --registry` (same registry); the board card text was read from the planning board (read only). No local data was sent anywhere.

---

## (A) Disposition verdict per original finding

Legend: FIXED AND VERIFIED (by my own probe/test/mutation), LIMITED BY A STATED RULE, DEFERRED, DOES NOT HOLD.

| # | sev | verdict | how I verified, and caveats |
|---|---|---|---|
| F1 | HIGH | **FIXED AND VERIFIED** | `probe2.mjs` A1/A1b: the library default still accepts the identity key (ZIP-215) and `{zip215:false}` refuses it, as before. A2/A2b: through the profile's own `verify` and `verifyEd25519` the identity key is now refused (`keys`). A3: all 8 small-order encodings (incl. the two non-canonical `y=p+...` ones) refused by `checkPublicKey`. B1 (S+L) and B2 (non-canonical R) refused (`bad-signature`). B3 (pk+T8, mixed order) refused at admission. B4 (R+T8 with same S, a cofactored-malleability test): refused, so I found no signature malleability. Platform's 210 Wycheproof vectors run in `check.mjs`; I checked the fixture count (117 valid, 64 invalid, 29 acceptable). Mutants R03 (decode with ZIP-215 in `checkPublicKey`) survives but is equivalent in effect: I enumerated `y` 0..18 (both sign bits) and none is a torsion-free point, so a non-canonical encoding of an admissible key does not exist; the check.mjs "non-canonical y" case is vacuous (the point it uses is the identity, refused as small order anyway). Judgement: sound. Note rule 3 says "29 acceptable", DISPOSITION says "21 mixed-order": both can be true (29 = 21 mixed + 8 small) but it should be said once. |
| F2 | HIGH | **FIXED AND VERIFIED** | C1 (kid relabelled to issuer, signed by other): `no-issuer-signature`. C2 (entry kid `other` signs a record whose kid is `issuer`): `no-issuer-signature`. C2b (other's signature relabelled as issuer's): `bad-signature`. Mutants N06 (killed) and my R09 (issuer test ignores suite: killed). Caveats: (a) C2c: if `keyOf` returns the same key for every kid, the profile cannot know; the kid-to-key binding is the registry's job (say so in rule 5); (b) new finding N3 (hostile in-process getters on signature entries defeat the issuer binding). |
| F3 | HIGH | **FIXED AND VERIFIED** (byte formats) | `fixtures/kat.json` exists and `check.mjs` compares against the committed file, not a fresh run. I RAN the Python implementation: 20 passed, 0 failed. It uses `cryptography` and the standard library only; it does not import or call any JS (read the file). It reads the expected values from `kat.json`, which the JS generated, so it proves the byte formats are reproducible, not that the JS is right about primitives (the primitives rest on RFC/ACVP/X-Wing vectors). I added a differential test: 400 random canonicalisation samples with quotes, control characters, U+2028, DEL, astral characters (`out/fuzz-canon.json`), compared with the Python canonicaliser: 0 mismatches; and 3000 samples `canonical -> parseSigned -> canonical` (0 mismatches). Not independently reproduced: the ML-DSA-65 signature, the X-Wing encapsulation and the shared secret (stated by Platform; no package here). The kat Python test only uses ASCII records, so its canonicalisation independence is weaker than it looks (my differential test covers that). Mutation: Platform's runner re-run by me: 89 killed, 0 survived, 1 pattern absent (N37, disclosed as equivalent). The first review's own runner on draft.2: 29 applicable, 29 killed, 25 patterns no longer exist (code rewritten); all of the former 17 survivors that still apply (M05, M06, M08, M16, M23-M25, M36-M40) are killed. |
| F4 | MED | **FIXED AND VERIFIED for the six named types; LIMITED, with a new finding (N2)** | `sign` and `verify` refuse the six strings under S1 (probe F4 rows). Rule 6 is written in PROFILE.md. But the table is an exact string match, default-allow: `Cosmoshot/Key-Set`, `cosmoshot/key-set/2`, `cosmoshot/key-set:v2`, `cosmoshot/key-set.` all sign and verify under S1 (probe). And `check.mjs` iterates `P.L1_ONLY_TYPES` itself, so deleting or renaming a type in the table passes all 406 checks (my R14, R15 survive). See N2. |
| F5 | MED | **FIXED AND VERIFIED** | C3 (junk countersignature appended): `ok:true`, reported in `rejected`. C3b (duplicate `(suite,kid)`): `duplicate-signature`. 9 entries: `too-many-signatures`. C4: 8 L1 entries (7 junk) verified in 40 ms; single L1 verify 4.7 ms; 256 KiB S1 record 13.7 ms. Mutant R08 (duplicate detection keyed by kid only) survives: test gap (N-mutation table). The choice (non-issuer failures never invalidate) is written in rule 5 and is sound. |
| F6 | MED | **FIXED AND VERIFIED** | H1: `seal` without context refused; H1b: `open` under another context fails (`open-failed`); AAD is length-prefixed; rule 14 states anonymous sealing, no sender authenticity, no replay protection. Key commitment (my first-review note) is still not stated (multi-recipient/franking limit): NIT, add one sentence. |
| F7 | MED | **FIXED AND VERIFIED** | H2: `Object.keys` of the module has no `_`/`ForTests`/`Randomness` name (full export list recorded); `test-support.mjs` is outside the shipped set per PIN.md/PROFILE.md. check.mjs has the export test. |
| F8 | MED | **LIMITED BY A STATED RULE (accepted in part): the rule is sound** | The exposure table and "L1 signing keys on a server or isolated context" are in PROFILE.md ("Side channels"), and check.mjs proves AES-GCM and Ed25519 against the known answers through `node:crypto` WebCrypto (ran; no skips on Node 20.19.6). The reference not defaulting to WebCrypto is acceptable for a draft: an async second code path would be a bigger risk. Weakness: the isolation advice is prose, not a numbered rule, and K1 open in a browser (the most exposed operation) has no mitigation; a consumer such as PLC gets a warning, not a control. Add it as a numbered rule. |
| F9 | MED | **DEFERRED (accepted in part): the reason is acceptable** | "Library choice and maturity" in PROFILE.md records pre-1.0, unaudited, the `hybrid.js` header, draft-11 match, upgrade gate, second implementation as a precondition for leaving draft. I re-ran Platform's V1-V5 combiner mutants (killed). The gate is prose; `verify-vendor.mjs` makes the version bump visible (manifest), which helps. Fine for a draft; not fine for production reliance (see (F)). |
| F10 | MED | **FIXED AND VERIFIED** | E1 sparse, E2 depth 20000, E4/E4b duplicate keys (also via `a`), E4c `__proto__` via escape, E5 accessor, E6 array extra, E8/E9 type NUL and 300 chars, E11 10 MB: all `ProfileError`s. Parser: no BOM, `\f` refused, trailing newline accepted, 512 KiB cap; 512 KiB worst cases parse in 40-60 ms (linear). Charset deviation: see (D). Two defects found: N4 (depth limits disagree between `canonical` and `parseSigned`) and N8 (size check after `TextEncoder.encode`). |
| F11 | LOW | **FIXED AND VERIFIED** | NaN, Infinity, -1, 301, 1.5, `'5'`, null all `policy`; `now = 2^53-1` expires; `now` required (killed by tests; my R27 killed). Mutant R07 (expiry skew direction) survives: test gap. |
| F12 | LOW | **FIXED AND VERIFIED for the finding; the broader claim DOES NOT HOLD (N5)** | J3 (zero X25519 half): now `ProfileError open-failed`. J5: structural codes remain `suite-refused, wrong-recipient, length, length, open-failed` (all on public data). A throwing `keyOf` becomes `internal`; async `keyOf` refused (`keys`). But DISPOSITION says "every public function is wrapped so only ProfileError escapes" and rule 16 says "only ProfileError leaves the API": `signingKeys`, `sealingKeys`, `k1Derive`, `b64u(null)`, `minSuite(x, null)` throw raw `RangeError`/`TypeError` (`out/probe4-output.txt`); check.mjs tests only `verify`. |
| F13 | LOW | **FIXED AND VERIFIED** | Error text is `bad-signature: <kid>` and never names a component; hedged ML-DSA is rule 12 and tested; replay/audience is rule 15. `unknown-key` versus `bad-signature` codes still reveal whether the issuer kid is registered (kid existence is normally public): NIT. |
| F14 | LOW | **FIXED AND VERIFIED** | K1 1 MiB: seal 103 ms, open 105 ms on this loaded host (load average about 28); 1 MiB+1 refused; record 256 KiB and signed text 512 KiB caps; but the boundaries are untested (my R17, R18 survive); caller `aad` has no cap (5 MB accepted): NIT. |
| F15 | LOW | **FIXED AND VERIFIED** | My own check (`tools/vendorcmp.py`, tarballs I downloaded with `npm pack`): 4 of 4 registry integrities equal the manifest; **41 of 41 retained files byte-identical** to the tarball files; the import closure of the vendored tree resolves completely (no unresolved relative import; all `@noble/...` imports exist; `profile.mjs` imports only vendored files); no `fetch`/`eval`/`new Function`/`child_process`/`process.env`/`Math.random` in the vendored tree. The "unused modules" complaint is only partly fixed: 32 files dropped, but the closure still carries modules the profile never calls (`frost`, `oprf`, `hash-to-curve`, `weierstrass`, `nist`, `misc`, `blake*`, `legacy`); acceptable. |
| F16 | LOW | **FIXED AND VERIFIED** | Counted in the fixtures: ML-DSA-65 sigGen 15 of 15, sigVer 15, `encapsulationKeyCheck` 10 (wired, read in check.mjs), Wycheproof Ed25519 210, AES-GCM 12 valid + 16 invalid. Negative `seal` tests for a non-reduced ML-KEM key and a zero X25519 half exist and pass. |
| F17 | MED | **FIXED FOR PLATFORM (with small gaps); DEFERRED for other repositories (reason acceptable, the list is incomplete)** | I redid the grep (section (C3)). Platform: all rows exist except two ops scripts (`ops/t1391/synthetic_video.py`, `ops/t521/image_responder.py`: `hmac.compare_digest` and sha256) and `foundation/recovery/audit-bundle.mjs` (sha256 only), `foundation/console-migration.mjs` (WebAuthn, covered by the accounts row in spirit). Other repositories by counts only: acceptable as deferral, but the list of repositories is wrong in two places. |

Summary of (A): 13 FIXED AND VERIFIED, 2 LIMITED/DEFERRED and accepted (F8, F9), F4 and F12 hold for the stated finding but carry a new finding each, F17 holds for Platform. **No finding is DOES NOT HOLD in the sense of an unfixed security flaw.** One statement in DISPOSITION is false (draft interchange, N1) and one is overstated (F12 claim, N5).

---

## (C) New findings introduced or exposed by the fixes

Severity scale: BLOCKER / HIGH / MEDIUM / LOW / NIT. None is a BLOCKER or HIGH.

### N1. MEDIUM. Draft.1 and draft.2 SIGNED RECORDS ARE interchangeable; DISPOSITION and the board note say they are not; there is no draft domain separation

Evidence (`probe2.mjs` X1-X4, `out/probe2-output.txt`): a draft.1 S1 record verifies under draft.2 (`ok:true`, same `id`); a draft.2 S1 record verifies under draft.1; the same for L1. The signed bytes (`cosmoshot/sign/v1\0S1\0type\0canonical`, ML-DSA context `cosmoshot/L1/<type>`) are byte-identical in the two drafts. Only K1 differs (X5/X6: a draft.1 envelope does not open under draft.2 and the reverse; X7: the L1-only type policy applies to draft.1 records as well). DISPOSITION ("draft.2 signatures and envelopes are NOT interchangeable with draft.1") and the T1641 board decision (3) are therefore wrong for signatures. Consequence: (a) any verifier still on draft.1 accepts a record that draft.2 refuses (a record whose kid is X signed only by Y, the F2 case, or any key set signed with S1), and nothing in the signed bytes or envelope tells a consumer which rules applied; (b) planning that depends on "draft.2 verifiers refuse draft.1 records (no overlap)" (the board mentions it for invitations) is not supported by the signature layer.
Exact change: either (1) correct DISPOSITION and the board note to say "signatures are interchangeable at the byte level; only the verifier's policy and K1 changed; retire draft.1 verifiers", or (2) if a hard break is wanted, change the domain strings (`cosmoshot/sign/v2`, ML-DSA context `cosmoshot/v2/L1/<type>`) and regenerate `kat.json`. Option 2 is the clean one if any draft.1 signature exists anywhere (none are known to).

### N2. MEDIUM. The L1-only table is exact-match and default-allow; near-name types sign under S1; the table content is not pinned by a test

Evidence: probe F4 rows: `Cosmoshot/Key-Set` (upper case is allowed by the charset), `cosmoshot/key-set/2`, `cosmoshot/key-set:v2`, `cosmoshot/key-set.` sign and verify under S1 (30-day Ed25519-only). A consumer that routes by prefix, case-folding or version suffix would treat them as key sets. `check.mjs` F4 loops over `P.L1_ONLY_TYPES` (the code's own list): my mutants R14 (drop `cosmoshot/endorsement`) and R15 (misspell `succession`) pass all 406 checks.
Exact change: (1) make the `cosmoshot/` namespace default L1: a type starting `cosmoshot/` is L1 unless it appears in a small `S1_ALLOWED_TYPES` list (empty today); (2) restrict `type` to lower case (see D2) or refuse a type that equals an L1-only type case-insensitively; (3) in check.mjs assert the literal six strings (`JSON.stringify(P.L1_ONLY_TYPES) === '[...]'`) and that each of `Cosmoshot/Key-Set`, `cosmoshot/key-set/2` is refused under S1 once (1) lands.

### N3. LOW. The issuer binding can be defeated by a hostile in-process object (signature entries are read repeatedly)

Evidence (`probe3.mjs` E5b2): a signature entry whose `kid` is a getter that returns `issuer` for the first four reads (duplicate check, issuer test, name check) and `other` for the fifth (the `keyOf` call) makes `verify` return `ok:true, issuer:'issuer'` for a record signed by `other`'s key. The record is snapshotted once (good); the entries are not. Data that comes through `parseSigned`/`JSON.parse` cannot have getters, so this is reachable only by hostile in-process code, hence LOW; but DISPOSITION F10 states the accessor TOCTOU is closed.
Exact change: take a canonical snapshot of `signed.signatures` the same way as the record (`JSON.parse(canon(...))` with the 8-entry cap checked first), or `Object.freeze`/copy each entry once; add a test with a getter on an entry.

### N4. LOW. Nesting limit is counted from different roots in `canonical` and `parseSigned`

Evidence (`probe3.mjs` D rows): a record whose body nests 31 deep signs and verifies as an object but `verifyText(JSON.stringify(signed))` refuses `too-deep`; depth 30 passes; depth 32 refuses at sign. A record that `sign` accepted cannot always be carried through the mandatory text door (rule 2).
Exact change: count the same way (`parseSigned` allows envelope depth 34, or `canonical` limits record depth to 30) and add a round-trip test at the limit.

### N5. LOW. "Only ProfileError leaves the API" is false for the key and helper exports

Evidence: `out/probe4-output.txt`: `signingKeys('S1',{ed25519: 31 bytes})` RangeError, `sealingKeys(5 bytes)` RangeError, `b64u(null)` TypeError, `k1Derive(undefined,'r')` TypeError, `minSuite('x', null)` TypeError. Rule 16 and DISPOSITION F12 say all public functions are wrapped; check.mjs tests only `verify`.
Exact change: wrap `signingKeys`, `sealingKeys`, `k1Derive`, `k1Aad`, `b64u`, `minSuite` with `guard` (and validate seeds as 32 bytes with `length`), or narrow rule 16 to "sign, countersign, verify, verifyText, seal, open, parseSigned, canonical". Test: a loop over every export with garbage arguments asserting `ProfileError`.

### N6. LOW. Several tested-looking paths are not actually pinned (my 15 real survivors, see (B))

Not a flaw in the code, a flaw in the claim "89 of 89 killed": Platform's mutants are the ones the author thought of. Fifteen of my 40 mutants of the changed code survive (table in (B)); the ones with security meaning: the L1-only table content (N2), skew applied to expiry (R07), `countersign` for L1 (R10, R11: nothing tests an L1 countersignature, so a countersign that produces a signature that never verifies passes), the `suite` argument of `keyOf` (R12), `record.suite` validation (R19), fail-open `catch { return true }` in `safeEd`/`safeMl` (R20, R21: unreachable on the tested inputs, but a fail-open default in verification code is a trap for the next edit).
Exact change: the tests listed in (B).

### N7. NIT. `safeEd` and `safeMl` swallow every exception into a boolean, and `checkPublicKey` costs a scalar multiplication on every verify

`catch { return false; }` is the right default, but since nothing tests it (R20, R21) add one test that makes the library throw (a key object accepted by `checkPublicKey` but rejected by the library cannot be built today: say so in a comment). The torsion-free test runs per entry per verify (about 1 ms); a registry that admits keys with `checkPublicKey` could pass a flag to skip the repeat, but "verify calls it on every key" is the safer default: keep.

### N8. NIT. `parseSigned` encodes the whole text before the size check

`te.encode(text).length > maxSignedText` allocates up to 3x the string before refusing. Add `if (text.length > LIMITS.maxSignedText) refuse('too-large')` first (characters never exceed bytes).

### N9. NIT. Older engines

`String.prototype.isWellFormed` (Safari 16.4+, Node 20+) is required by `canon` and `parseSigned`; on an older browser every call becomes `internal` (fail closed, but unusable). State the minimum engine in PROFILE.md; browsers were not run (see (F)).

### N10. NIT. The Python second implementation (answer to "is it really independent")

It imports nothing from the JS (stdlib and `cryptography` 41 only) and was not generated from JS code. It is independent for: canonical JSON of the profile's value subset, signed bytes, record ids, HKDF seeds, Ed25519 signatures, K1 AAD, AES key/nonce/ciphertext. It does not verify (it only signs), does not cover `checkPublicKey`, the parser, the policy logic, ML-DSA, X-Wing. It reads expected values from the JS-generated `kat.json`. Fine for a byte-format check; do not describe it as "a second implementation of the profile".

---

## (B) Mutation results

### B1. First review's harness (`mutate.py` from plc-t1606, paths retargeted to draft.2; `out/orig-harness-on-draft2.*`)

29 mutants applicable to the draft.2 text: **29 killed, 0 survivors**. 25 patterns no longer exist because the code was rewritten (M01-M03, M07, M10, M12-M14, M17-M19, M21, M26-M27, M31-M33, M41-M42, M44, M49-M53 and the vendored M55 placeholder). Former survivors that still apply and are now killed: M05, M06, M08, M16, M23, M24, M25, M36, M37, M38, M39, M40.

### B2. Platform's own runner (`mutation/mutate.py`, retargeted to my scratch; `out/platform-mutation-rerun.txt`)

Baseline 406 passed. **89 killed, 0 survived, 1 pattern not found (N37, which Platform discloses as an equivalent mutant it removed).** Platform's claim "89 of 89 applicable killed" is reproduced. Note the runner replaces the first occurrence of a text; I did not audit each Platform mutant for being a no-op beyond the NOOP check.

### B3. My own 40 mutants of the changed code (`tools/my_mutate.py`, unmodified `check.mjs`, `out/my-mutation.txt`)

18 killed, 21 survived, 1 no-op (R37, my pattern equalled its replacement; ignore). I classify the 21 survivors:

| id | mutation | verdict | proposed test |
|---|---|---|---|
| R03 | `checkPublicKey` decodes with ZIP-215 | equivalent in effect (no non-canonical encoding of an admissible key exists, enumerated y 0..18) | none, replace the vacuous nc test by a comment |
| R04 | Ed25519 key length check removed | equivalent (fromBytes throws, same `keys`) | none |
| R29 | AAD built from `recipient.kid` not `envelope.rkid` | equivalent (equal by the earlier check) | none |
| R38 | HKDF salt `[0]` instead of none | equivalent (HMAC zero-pads: salt of zero bytes is the default) | none; useful to know it is not detectable |
| R39 | seal: publicKey length check removed | equivalent (library throws, mapped to `keys`) | none |
| R22 | L1 sign without ML-DSA key: raw error instead of `keys` | fails closed, different code | assert `keys` |
| R34 | `verifyEd25519` without `isBytes(msg)` | equivalent in practice | none |
| R07 | expiry skew direction flipped (`now + skew >= expires`) | **real gap** | record accepted at `expires` with skew 10 and now = expires+9, refused at expires+10 |
| R08 | duplicate check keyed by kid only | **real gap** (changes behaviour for same kid, other suite) | an L1 record with an S1 entry of the same kid is accepted/ignored, not `duplicate-signature` |
| R10 | `countersign` L1 Ed25519 half under the S1 domain | **real gap** | L1 `countersign` then `verify` lists the countersigner |
| R11 | `countersign` L1 ML-DSA without context | **real gap** | same test as R10 |
| R12 | `keyOf` called without the suite | **real gap** | `keyOf` that returns a key only for the right suite |
| R13 | result `suite` field wrong | real, trivial | assert `r.suite` for S1 and L1 |
| R14 | L1-only table: endorsement dropped | **real gap, security meaning** | literal list test (N2) |
| R15 | L1-only table: succession misspelled | **real gap, security meaning** | literal list test (N2) |
| R16 | `seal` does not validate `recipient.kid` | real gap | `seal` with a kid containing NUL or 129 characters refused |
| R17 | `parseSigned` size cap `>` to `>=` | real gap | text of exactly 524288 bytes accepted, +1 refused |
| R18 | record size cap `>` to `>=` | real gap | canonical record of exactly 262144 bytes accepted, +1 refused |
| R19 | record.suite not restricted to S1/L1 | real gap | `sign({suite:'S2'...})` refused `suite` |
| R20 | `safeEd` fails open | real gap in test, unreachable in practice | see N7 |
| R21 | `safeMl` fails open | real gap in test, unreachable in practice | see N7 |

So **15 real survivors** (R07, R08, R10-R21 less equivalents) against Platform's 0. Each is a missing test, not a found vulnerability, except N2 (R14/R15), which is a real policy-pinning weakness. Killed (18): R01, R02, R05, R06, R09, R23-R28, R30-R33, R35, R36, R40.

### B4. Probe-based differential checks (not mutations)

3000 random value round trips `canonical -> parseSigned -> canonical` and `JSON.parse` agreement: 0 mismatches. 400 samples JS canonical versus an independent Python canonicaliser: 0 mismatches.

---

## (C3) Inventory re-check (F17)

Method: `git grep -l -i -E` over tracked `*.mjs *.js *.cjs *.ts *.tsx *.py *.sh *.html *.go *.rs *.rb *.yml` in each of the 31 git repositories under `/cosmoshot`, excluding `node_modules`, `vendor`, `dist`, the profile folder. Pattern: sha-256/512/1, createHash, hmac, aes, pbkdf2, argon2, bcrypt, ed25519, ecdsa, rsa, rsassa, jwt, `subtle.`, randomBytes, getRandomValues, nacl, scrypt, createSign, createVerify, x509, generateKeyPair, createCipheriv, hashlib, secrets.token, os.urandom, `from cryptography`, `node:crypto`. 2366 matching files (all kinds: `out/inventory-grep-files.tsv`); a "strong" subset (signing, encryption, KDF, JWT, HMAC, certificates: `out/inv-strong-files.tsv`; non-test: `out/inv-strong-nontest.tsv`, primitives per file `out/inv-primitives-by-file.tsv`). My grep is broad and has false positives (`bcrypt` matches the substring in `webcrypto`; `jwt` in redaction regexes).

**Platform (INVENTORY says fully covered).** Every strong non-test file I found is in a row of INVENTORY.md except: `ops/t1391/synthetic_video.py` and `ops/t521/image_responder.py` (HMAC `compare_digest` token compare, sha256), `foundation/recovery/audit-bundle.mjs` (sha256 over a file list), `foundation/console-migration.mjs` (WebAuthn options through the library; the accounts row covers it). `contracts/revocation-feed` is a row but its Ed25519 use is in `check.mjs` (a fixture), not in `feed.mjs`: the verdict "a revocation is L1-only" is a prescription, not an inventory of existing signing. `contracts/connections/*/registry.mjs` and `second-impl/decide.py` hits are secret-name lists (row exists). `platform/vendor/connection-registry` duplicates. Result: Platform is complete for signing and encryption; 4 hash/HMAC scripts in `ops/` and recovery are unlisted (LOW).

**Other repositories (by match counts only; what each owner must classify).** Per non-test strong-file counts from my grep versus INVENTORY's counts: sonalon 15 (inventory 28; mostly WebCrypto `bcrypt` false hits and one x509), infra 9 (12; ed25519 4, x509), aiofourown 13 (12; RS256/RSASSA Access JWT, Ed25519, PBKDF2, nacl), cosmogenitor 9 (10; `createSign`, WebCrypto), cyberplanetary-operations 21 (8; ed25519 8, generateKeyPair 8, x509 9, `from cryptography` 5: evidence scripts, test certificates and keys), privatelocalchat 12 (7; AES-GCM, PBKDF2, WebAuthn, Ed25519), tools 10 (5; ECDSA, Ed25519, `hmac.new` 2, JWT), planner 3 (1; ecdsa, ed25519, jwt), model-runtime 2 (3), connection-registry 2 (2), emma-server 1 (1; `createHmac`), lipsync 1 (1; `nacl`, a vendored third-party demo), privatelocalchat-site 1 (1; PBKDF2 mention in a privacy page).
**Not in INVENTORY or contradicted by it:**
- `emma-feedback` (5 non-test files: `src/access.mjs` RS256 Cloudflare Access JWT verification, `src/feedback.mjs` and `feedback-self.mjs` PBKDF2-SHA-256 100 000 iterations): the repository is not named at all (a copy sits under aiofourown `export/emma-feedback`).
- `cyberplanetary` (INVENTORY: "None"): `docs/standards/system/identity-and-claims/make_fixtures.py` builds `cpk:ed25519` attribution signatures: the claim-record standard defines its own signature format (the Platform `claim-record-second-validator` row is its consumer). The owner must classify the specification, not only the fixture script.
- `concepts` (INVENTORY: "None"): one hit, a WebAuthn word in a scanner list: false positive.
- `authored-profiles`: one hit, a secret-name regex: false positive.
- `media_prod`, `social-video-studio`, `skills`, `ecosystem-simulator`: hash/random hits only (shell and Python digests, a Rust simulator): not signing; unlisted but harmless.
- `cosmogenitor-t1376` is a second working copy of cosmogenitor (not a repository in the list; do not count twice).
- `privatelocalchat` (PLC's own, a conflict): the strong files are `chat/crypto.mjs`, `chat/vault/vault.mjs`, `chat/transfer/settings-transfer.mjs` and tests/baselines; PBKDF2-SHA-256 and AES-256-GCM through WebCrypto, WebAuthn; I did not classify them for this review.

The INVENTORY's "Still unknown: any signed record issued today with a lifetime over 30 days" remains unanswered outside Platform, as it says. The Platform answer is "claim records and fences" by inference, not by measurement.

---

## (D) The deviations Platform asked me to judge

1. **F8 not defaulting to WebCrypto: ACCEPTABLE.** Reason: the PQ parts cannot use WebCrypto at all, so a split implementation doubles the code paths that every consumer must test; the proof that WebCrypto reproduces the AES-GCM and Ed25519 known answers exists and ran. The side-channel statement should become a numbered rule (see F8).
2. **F9 documentation and gate only: ACCEPTABLE for a draft.** An upgrade gate in prose plus `verify-vendor.mjs` is proportionate; leaving draft needs the independent ML-DSA/X-Wing implementation Platform already names.
3. **Mixed-order Ed25519 keys refused: SOUND.** Honest keys from any RFC 8032 generator are in the prime-order subgroup; refusing mixed-order keys removes the Wycheproof "acceptable" class from the interop surface. Cost: one scalar multiplication per verify. Risk: another library that admits mixed-order keys would disagree; the profile is the arbiter, and `checkPublicKey` is stated as the admission rule. Keep.
4. **The six L1-only type strings: ACCEPTABLE AS A PLACEHOLDER; not acceptable as the mechanism (N2).** The set matches PROPOSAL.md's kinds; the strings are Platform's choice and T1607/PLC must agree them. The matching rule must change (namespace default-L1, lower-case type) and the table must be pinned by a literal test.
5. **Name charset allows upper case and `:`: ACCEPTABLE for `kid` and `context`, NOT for `type`.** `kid` already exists in upper case in the wild and there is no ambiguity (NUL, space, controls excluded; `\0` separators in prefixes and labels stay unambiguous). For `type`, upper case creates alias types (`Cosmoshot/Key-Set`) and weakens the L1 table (N2). Restrict `type` to `[a-z0-9][a-z0-9._:/-]*`.
6. **Vendored-tree trim 73 to 41: ACCEPTABLE, verified.** All 41 files byte-identical to the registry tarballs, import closure complete, manifest hash recorded in PIN.md. It is a trim to the import closure, so unused code still ships (frost, oprf, blake, nist curves); a bundler would remove it, a fixed vendor tree cannot. The manifest is itself not signed; PIN.md names its sha256.
7. **K1 1 MiB cap: ACCEPTABLE, a real limit for PLC.** Seal/open at 1 MiB took about 100 ms each here; one JS call cannot hold more without blocking a browser thread. PLC's vault items and exports are larger in places (PLC will need the later streaming profile or its own chunking with a per-chunk context counter); say so in PROFILE.md.

---

## (E) Vendored libraries (re-verified)

`npm pack` of `@noble/post-quantum@0.7.1`, `@noble/curves@2.4.0`, `@noble/ciphers@2.4.0`, `@noble/hashes@2.4.0` into `up/` (public registry only). Results (`out/vendor-compare.txt`, `out/verify-vendor-registry.txt`): all four `dist.integrity` values equal `vendor-manifest.json` and `PROVENANCE.md`; **41 of 41** retained files are byte-identical to the tarball files and their sha256 equal the manifest; no extra and no missing file; every relative and package import in the vendored tree resolves to a retained file; no network or dynamic-code primitives, no `Math.random`; `LICENSE` and `package.json` retained. Platform's own `verify-vendor.mjs --registry` also reports "vendor verified against the registry".

---

## (F) What is NOT verified, and what a reader may conclude

Not done: no Safari, iPhone, Firefox or WebKit run; no Chromium run; no browser run of `check.mjs`; no Cloudflare Workers run; no Node 22 run (Node 20.19.6 only); no side-channel or timing measurement beyond coarse wall-clock numbers on a loaded host; no review of the `@noble` source beyond what the probes and the first review touched (and the observation that the library header calls its hybrid code "flawed and likely redundant"); no independent ML-DSA or X-Wing implementation (neither Platform's nor mine); the ML-DSA-65 signature and X-Wing encapsulation in `kat.json` rest on ACVP and draft vectors only; X-Wing is an individual-submission draft (draft-11), not an RFC; ML-DSA/ML-KEM libraries are pre-1.0 and unaudited; no fault injection; no formal model; I did not review PLC's own vault; the other repositories' crypto was counted, not classified; I did not review the registry/rotation/revocation records that the profile defers.

A reader MAY conclude: Platform's claims were reproduced (406 checks, 89 of 89 of its own mutants, 20 of 20 Python checks, 41 of 41 vendored files, pins equal); each of the 17 original findings is fixed or honestly limited; strict Ed25519, small-order and mixed-order refusal, issuer binding, minimum-suite for six types, K1 context, size and parser limits work as written on Node 20; the byte formats are pinned by known answers that a Python implementation reproduces for the classical parts.

A reader MAY NOT conclude: that the profile is secure, certified or audited; that the post-quantum components are independently reproduced or side-channel resistant; that draft.1 and draft.2 signed records are distinguishable (N1); that the L1-only policy cannot be bypassed by a variant type name (N2); that every public function is exception-safe (N5); that the inventory outside Platform is complete or classified; that anything runs in a browser or a Worker.

---

## Verdicts

| part | verdict | exact fixes |
|---|---|---|
| S1 (Ed25519) | **ACCEPTABLE AS DRAFT** | N1 (decide interchange with draft.1), N2 (type-name policy), N3 (entry snapshot) |
| L1 (Ed25519 AND ML-DSA-65) | **ACCEPTABLE AS DRAFT** | N2, tests for L1 `countersign` (R10, R11), `keyOf` suite argument (R12); no change to the construction |
| K1 (X-Wing, HKDF, AES-256-GCM) | **ACCEPTABLE AS DRAFT** | N5 (wrap `sealingKeys`/`k1Derive`), cap and boundary tests, one sentence on key commitment; state the 1 MiB limit consequence for consumers |
| signed-record envelope (canonical JSON, parser, limits, countersignatures) | **ACCEPTABLE AFTER FIXES** | N4 (depth root), N8 (size check order), boundary tests R17/R18, R19 |
| library choice and vendoring | **ACCEPTABLE AS DRAFT** | none new; not acceptable for production reliance until an independent ML-DSA/X-Wing implementation and an external audit exist |
| INVENTORY.md | **ACCEPTABLE AFTER FIXES** | add `emma-feedback`, correct the "none" for `cyberplanetary` (claim-record signature format), list the three `ops/`/recovery hash scripts, say that counts use a pattern list, record the classification owners; unchanged: classification of other repositories is each owner's |

**Overall: ready to pin as the programme format: NO (yet), but close.** What blocks: (1) N1: the draft.1/draft.2 signature interchange statement is false and must be corrected or the domain strings bumped before anything signed under draft.1 or draft.2 is relied on; (2) N2: the minimum-suite table can be bypassed by a variant type string and its content is unpinned; (3) pin the tests behind N2, N3, N5 and the real survivors of (B3) so the "0 survivors" claim is true for the next reviewer's mutants too. None of these needs a redesign; a draft.3 with them, one more run of `check.mjs`, the Python check and `verify-vendor.mjs --registry`, would be enough to pin the S1, L1 and K1 formats as DRAFT-STABLE. Leaving draft additionally needs an independent ML-DSA and X-Wing implementation and an external audit, as Platform already says.

## Checked by the plc team before delivery (2026-11-30)

The plc team reproduced, on its own export of platform commits 6dece47 (draft.1) and 9e666283 (draft.2) with Node 20.19.6: **N1** (a draft.1-signed S1 record verifies under draft.2: `ok:true`, the same `id`, so the signature layer is interchangeable across the drafts and the DISPOSITION statement that it is not is false), and **N2** (`cosmoshot/key-set` is refused under S1 with `suite-too-weak`, but `Cosmoshot/Key-Set` and `cosmoshot/key-set/2` sign and verify under S1). The other findings rest on the reviewer's evidence in `/var/lib/cosmoshot/plc-t1642/` (probes, mutation results, upstream comparison, the Python implementation run). This is a programme-internal independent review, not a certification and not an external audit. The reviewer and the plc team raised the original 17 findings and so are invested in them being fixed; the review looked for what the fixes broke. A later change to draft.2 needs a new review card.
