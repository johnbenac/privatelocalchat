# Resource profiles 0.1.0-draft.6

**Draft for review. PROVISIONAL and platform-owned. Not a Cyberplanetary standard.** Task T783 (platform), serving O89.
Read [RULES.md](RULES.md) first. [ACCEPTANCE.md](ACCEPTANCE.md) records the checks and reviews and is outside the manifest.

A profile is a separate descriptor that describes an existing resource by logical id, revision, byte digest and location,
with its kind (inert or executable), required and optional capability profiles, exact dependency entries, private catalog
metadata and a selected public projection, and a crosswalk to the existing contracts. It changes none of them. It does give the resource an id of its own (the owner's original id is recorded in the crosswalk, not reused).

| File | Purpose |
| --- | --- |
| `validate.mjs` | Normative validator, closure check, identity and public projection. Dependency-free. |
| `schema.json` | Shape only. |
| `fixtures/` | Eighteen valid descriptors. Real: three Cosmogenitor model manifests (SpeechT5 as its manifest plus nine real files, no composite digest); five public snapshots (Cosmogenitor feeds at two times, two presets, Sonalon's feed); one service endpoint (aiofourown's reader). Synthetic (nine): private model, authored metadata, live feed, private contacts, standalone asset, workflow, application code, and the two distributors of the same bytes. |
| `diff.mjs`, `second-impl/` | A second implementation of the closure check written from RULES.md alone, and a differential harness comparing the two on seeded random cases. `REQUIRE_SECOND=1 node diff.mjs`. Without the switch a missing second implementation exits 2, never 0. |
| `snapshots/` | Committed dated copies of the public data the real fixtures pin, with `SHA256SUMS` and sources. The live URL is the authority. |
| `check.mjs` | 194 checks: every fixture, one case per rule, identity, projection, fail-closed closure, ordering. `node check.mjs`. |
| `existing.mjs` | Runs the owners' own tests unchanged, proves their fixture bytes did not move, and that the real fixtures here still match the live files. `REQUIRE_EXISTING=1 node existing.mjs`. Without the switch, a missing repository exits 2, never 0. |
| `SHA256SUMS` | The frozen files of this draft. `sha256sum -c SHA256SUMS`. |

Run with the node binary pinned by the platform repository (`node_modules/node/bin/node`). The contract itself needs no
dependency, no network and no clock.
