# Acceptance record: resource profiles 0.1.0-draft.6

**Status: a versioned delta on draft.5, not separately accepted.** Taskboard accepted draft.5 (platform ae77d59) on 2026-11-19
as the provisional, platform-owned draft that closed T783; the limits in draft.5's ACCEPTANCE.md all still apply here: the closure
arithmetic is "implemented twice", not "independently implemented"; A1 is shown for the named Cosmogenitor and aiofourown sets and
not for CP 0003, 0009 and 0010; A3 holds for identical bytes only; large-resource acquisition, provenance, disclosure authority and
other location kinds are not covered; nine fixtures are synthetic; capability profile ids are opaque. Not a Cyberplanetary standard.

## Changes from draft.5 (cyberplanetary's re-read of draft.5)

- `mediaType` is now part of an artifact's identity: `sameResource` and `idConflicts` treat the same bytes under another media type
  as different. An artifact's `name` stays a label and is not identity (reason in RULES section 2). **This changes results**: an
  input that differed only in `mediaType` was the same resource in draft.5 and is not in draft.6.
- The circular sentence about who mints an id is replaced: no owner is bound to an id by this draft and publishing first confers none.
- RULES section 2 no longer says a later version may rename `locations` to `sources`; it agrees with section 11.
- `idConflicts` is stated to be a helper that nothing in the contract makes a consumer call.
- Draft.5's ACCEPTANCE row for cyberplanetary was corrected: their review was of draft.4 plus a reader pass of draft.5, not an acceptance.

## Defect found while re-running (platform, after cyberplanetary's re-read)

`second-impl/test_closure.py` ran `closure.py` with a working directory hardcoded to the scratch folder where it was written, which
was deleted afterwards. It passed while that folder existed and failed (`FileNotFoundError`) from the repository, so "all tests pass"
in draft.5's record was not reproducible, and cyberplanetary had not run it. Draft.6 changes that one line to use the test file's own
directory. Draft.5's `test_closure.py` still has the original line. The change leaves `closure.py` and every report unchanged.

## Local checks run by the author (2026-11-19, platform), pinned node 22.22.2

`node check.mjs`: 194 checks passed. `REQUIRE_EXISTING=1 node existing.mjs`: 44 checks, 0 failed, 0 skipped.
`REQUIRE_SECOND=1 node diff.mjs 1500`: identical byte for byte (the closure check is unchanged from draft.5). `second-impl/test_closure.py`: all tests pass, run from the repository and from another directory. Mutation checks: removing `mediaType` from `sameResource`, or from `idConflicts`, each fails `check.mjs`. The mutation checks are the author's own runs and have not been reproduced by another party.

## Reviews

Cyberplanetary re-read draft.6 for C2 and C6 only, as a reader, and reproduced `sha256sum -c`, `check.mjs` (194) and `existing.mjs` (44/0/0); they did not re-run the second implementation or the mutation checks, and found nothing else wrong. That read was of commit e21337c, before the one-line test fix above. The independent reviews of earlier drafts and the second implementation were by one model family (Nemotron Ultra, free lane).
