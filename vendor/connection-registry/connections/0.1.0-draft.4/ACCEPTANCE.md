# Acceptance record: portable connections 0.1.0-draft.4

Outside the manifest, so it can record reviews after the draft is frozen. Status: **draft, not accepted.** Nothing here is deployed, packaged (T881 extracts the package
after acceptance) or used by an application. PROVISIONAL, platform-owned, not a Cyberplanetary standard. Drafts 1 (`1adcf59`), 2 (`94ddcde`) and 3 (`349405e`) are reviewed archives. **Draft.4 is draft.3 with wording only**: `registry.mjs`, `check.mjs`, `diff.mjs`, `existing.mjs`, `file-store.mjs`, `concurrency*.mjs`, `schema.json`, the baseline, the fixtures, the vectors and `second-impl/decide.py` are byte-identical to draft.3 (compare the SHA256SUMS lines); only RULES.md, README.md and this record changed.

## What the acceptance claims, and does not

- **A1** (change a model host without changing the content store, catalog or contact authority; change a distributor without changing content identity): shown by `check.mjs`
  on the registry and on real T783 descriptors. Swapping the compute selection changes only the compute slot and no connection revision; swapping the distributor changes the
  URLs and never the id, revision, name, digest or size. The registry has no "content store" or "contact authority" object (cyberplanetary's note): the claim is that the other
  roles' selections, revisions and decisions do not move. Not shown: a real byte transfer from a real distributor (T794).
- **A2** (known private contacts connect by explicit configuration, no public listing): shown for the configuration path (a hand-configured contact with no catalog asks once and
  then connects; the public export lists nothing private; an invitation-shaped import adds a provider and a connection and grants nothing). It does not show that a call never
  reaches a catalog; it shows an unselected catalog role answers `local`. **The invitation path is not proved here and cannot be:** it is proved under T792, which depends on
  T787, which depends on T784; taskboard agreed.
- **A3** (a selected grant applies to later permitted calls; a change of scope or destination gives one decision): shown on 100-call runs. "One decision" means one stable
  decision id: the registry cannot make a host ask only once, it gives the host the id to ask about once. Draft.3 closes cyberplanetary's R1: two grants that together name every
  operation and category of a call but never together cover it now give a decision that says so (`combination: true`); the registry still never combines grants.
- Not covered: the real browser stores of the apps, a real secret store, real network behaviour (and where a `.local`, `.internal` or private-looking name resolves: the registry
  checks the spelling), a closed vocabulary of grant categories, the browser provider-settings test, authority (T789), transport (T787), the extracted package (T881), power loss on
  the directory store.

## Changes from draft.3 and draft.2

- Draft.4: the remaining bare "provider" in prose (RULES lines named by cyberplanetary) qualified as "connection provider"; nothing else.

## Changes in draft.3 from draft.2 (the re-reviews of platform `94ddcde`)

- **cosmogenitor** (adapter possible; nothing blocking after one decision): a retired connection id can be revived as a new live revision after its tombstone, as their store does; their
  58 endpoint-identity vectors are now a test (nothing the registry accepts is refused by their controller, every identity both accept is equal, and the registry is stricter in exactly
  twelve documented cases, listed in RULES section 14).
- **cyberplanetary** (R1 to R3, names, and A3 withheld until R1): R1 closed as above; R2 closed by one deep state check for every public function (they now agree on a corrupt state; the
  answer is remembered per state object); R3 stated as a limit; the remaining bare "provider" in prose qualified (references to other teams' own documents keep their names).

## Local checks run by the author (2026-11-19, platform), pinned node 22.22.2

- `node check.mjs`: 469 checks passed. `node concurrency.mjs`: 47 checks passed three runs in a row at a load of 10 on 16 cores.
- `REQUIRE_EXISTING=1 node existing.mjs`: 22 checks, 0 failed, 0 skipped (clean clone of Cosmogenitor at 8590fa80; their browser test not run).
- `REQUIRE_SECOND=1 node diff.mjs`: 1500 seeded cases on each of four seeds identical in every specified member between `registry.mjs` and `second-impl/decide.py`, with roughly 200 allow, 40
  deny, 225 decisionRequired and 80 unavailable per seed.
- Mutation checks on scratch copies: draft.3's rules each make `check.mjs` fail when removed, except dropping `key` from the exact credential-name list, which changes nothing because the
  segment rule refuses `key` too (an equivalent mutant).

## Independence of the second implementation, and the lanes

The `combination` member in `second-impl/decide.py` was added by platform, not by the implementer: the free model quota was exhausted (it resets at 19:00 EST) and the Sonnet credit balance
was too low, so the implementer could not be sent back. RULES section 7 step 7 specifies the member literally; the edit is marked in the code and recorded in its README. For that member the
second implementation is not independent of the registry. The independent Nemotron Ultra review of draft.2 and draft.3 did not run for the same reason; it will be retried after the reset.

## Reviews

| Reviewer | Scope | State |
| --- | --- | --- |
| cosmogenitor | drafts 1 to 3 against their code; 58 vectors supplied | **Confirmed on draft.3: nothing blocks an adapter from their records; asked to keep `key_id`, `auth_mode`, `sas_url` refused.** Nothing open from them |
| cyberplanetary | reader's reviews of drafts 1 to 3 (13 points, R1 to R3, names), by a subagent of theirs, not the formal CP 0000 review | **Draft.3: R1, R2 and R3 fixed on probe; no longer withholds A3 on R1**; reservations as scoped here (no independent model review of drafts 2 or 3; second implementation covers `decide` only and not the `combination` member); one leftover (bare "provider" in prose) fixed in draft.4. They did not read the revival change in section 6 or the T783 pin |
| plc, sonalon, devops | draft.1 rows and sections | Answered; corrections adopted in draft.2 |
| taskboard | links, edges, T792 deadlock, T881 | Answered |
| Independent review, Nemotron Ultra (free lane) | draft.1: A1 A2 A3 met | Done on draft.1; **not run on drafts 2 or 3** (quota) |
| Independent review, Sonnet 5.5 on API credits | drafts 2 and 3 | Did not run (credit balance too low) |
| My own adversarial passes | author, not independent | Found the defects listed in the notes of each draft |

## Not established

The second implementation (`decide` only) and the draft.1 review were by one model family. Drafts 2 and 3 have had no independent model review. `decideCandidates`, `resolveSources` and the
commands are not compared by a second implementation. Nothing runs in a real browser or against a real secret store. The deep state check is a well-formedness check, not a proof that a state
was reached by the commands. The union credential rule is only as complete as the two lists it joins.
