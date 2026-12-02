# Second implementation of decide

`decide.py` is a second, independent implementation of `decide` (RULES.md section 7, with sections 3 to 5), written by Nemotron 3 Ultra
(free lane) from `RULES.md` alone, by instruction: it was given no access to `registry.mjs`, `check.mjs`, `diff.mjs`, `concurrency.mjs`,
`existing.mjs`, the fixtures or any other implementation, and its tool logs were audited afterwards (each run opened only `RULES.md` and its own
output files). `test_decide.py` is its own test file. Platform did not edit `decide.py` except for ONE edit in draft.3 (marked in the code): the `combination: true` member of a scope-changed decision, which RULES section 7 step 7 specifies literally. The free model quota was exhausted (resets 19:00 EST) and the API credit balance too low, so the implementer could not be sent back; for that member `decide.py` is therefore not independent of the registry. Platform changed only how `test_decide.py` locates and
starts `decide.py` (every call site and two imports), so it runs from any directory with the interpreter that runs it; no assertion was touched.

It was written in five rounds against a specification that was revised between them; each round came from something `diff.mjs` showed:

1. Draft.1, round 1: the `change` object's discriminator member was unnamed (the implementer wrote `type`; the registry says `kind`) and the endpoint
   query was said to be "as the URL parser serializes it" without saying that order is kept (the implementer sorted it). Both are spec gaps; RULES now says so.
2. Draft.1, round 2: `addedCategories` and `addedOperations` did not say they are sorted and unique. A spec gap; RULES now says so.
3. Draft.2, round 3: RULES gained the capability slot, local `http`, the scheme in the identity, network routes that name their endpoint and a boolean
   `routeAvailable`; the implementer updated its code from the new text.
4. Draft.2, round 4: the update introduced a bug of the implementer's own (the destination of `https://x.example.net/` came out with a doubled slash, so
   no grant matched). That one was an implementation defect, not a spec gap: it was reported to the implementer as a symptom only and fixed by it.

Its purpose is to test whether the specification is enough for someone else to implement, and to give `diff.mjs` a second reading of the rules. It is a
test instrument, not a supported library. It covers `decide` only; `decideCandidates`, `resolveSources` and the commands are not compared.
`REQUIRE_SECOND=1 node diff.mjs` compares the two on seeded random registries built through the public commands, including corrupt stores (a missing
provider, a missing endpoint, a network route that lost the endpoint it names).
5. Draft.3: one member added by platform (see above), after cyberplanetary's R1.
