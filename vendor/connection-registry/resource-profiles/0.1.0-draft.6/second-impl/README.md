# Second implementation of the closure check

`closure.py` is a second, independent implementation of `checkClosure` (RULES.md sections 3 and 5), written by Nemotron 3 Ultra
(free lane, read-only except its own scratch) from `RULES.md` and `schema.json` alone, by instruction: it was given no access to
`validate.mjs`, `check.mjs`, `existing.mjs` or the fixtures, and its tool log was audited afterwards (it opened only those two
spec files and its own output files). `test_closure.py` is its own test file (30 tests). Platform did not edit `closure.py`. Platform changed ONE line of `test_closure.py` in draft.6: the test ran `closure.py` with a working directory hardcoded to the scratch folder it was written in, which no longer exists; it now uses the directory of the test file. Draft.5 still has the original line, so draft.5's `test_closure.py` cannot run outside that deleted folder.

Its purpose is to test whether the specification is enough for someone else to implement, and to give `diff.mjs` a second reading
of the rules. It found specification gaps (an empty list versus an absent member; null handling), now stated in RULES section 5.
It is a test instrument, not a supported library. `REQUIRE_SECOND=1 node diff.mjs` compares the two on seeded random cases.
