# Portable connections 0.1.0-draft.4

**Draft for review. PROVISIONAL and platform-owned. Not a Cyberplanetary standard.** Draft.4 supersedes drafts 1 to 3 (kept as reviewed archives; draft.4 is draft.3 with wording only; see the opening of RULES.md). Task T784 (platform). T783 input pinned at
platform `e5cd7b3` (`contracts/resource-profiles/0.1.0-draft.6/`). Read [RULES.md](RULES.md) first. [ACCEPTANCE.md](ACCEPTANCE.md)
records the checks and reviews and is outside the manifest.

A portable connection registry: eight connection roles bound and selected separately (and, per role, one slot per capability when a host keeps separate defaults), connection records with immutable revisions,
explicit route choices (never a silent fallback), standing grants bound to (role, destination, scope) with one decision when the destination
or scope changes, secrets as host-resolved names only, mirrors for distributors, and configuration export and import that carry no
credential and no consent.

| File | Purpose |
| --- | --- |
| `registry.mjs` | Normative pure state machine: validators, `apply`, `decide`, `decideCandidates`, `resolveSources`, `diagnose`, export and import, stores. No imports except the T783 validator. |
| `file-store.mjs` | Reference directory store (Node only): each version is a complete file published by an atomic `link()`. |
| `schema.json` | Shape only. |
| `fixtures/` | Eight configurations: neutral local-only, first-party-style, self-run, self-run over plain http to local addresses, private-cluster, private contact, one connection provider offering several roles, text and speech as two slots of the compute role. |
| `check.mjs` | Every rule, the three acceptance conditions, credentials, export and import, mirrors, SHA-256, in-process concurrency. `node check.mjs`. |
| `concurrency.mjs`, `concurrency-child.mjs` | Six processes in parallel on a scratch directory (with a host-injected jittered backoff), five rounds of SIGKILL, pruning. `node concurrency.mjs`. |
| `existing.mjs`, `cosmogenitor-baseline.json` | Makes its own clean shallow clone of Cosmogenitor at the pinned commit, runs their six named pure tests unchanged, checks the guarded files against the recorded hashes before and after, and checks the T783 pin still verifies. `REQUIRE_EXISTING=1 node existing.mjs`. A failed clone exits 2 without the switch, never 0. |
| `diff.mjs`, `second-impl/` | A second implementation of `decide` written from RULES.md alone (three rounds, each closing a gap in the spec), and a differential harness over seeded random registries. `REQUIRE_SECOND=1 node diff.mjs`. |
| `vectors/` | Cosmogenitor's 58 endpoint-identity vectors (their real `endpointIdentity` at 8590fa80), compared by `check.mjs`. |
| `SHA256SUMS` | The frozen files of this draft. `sha256sum -c SHA256SUMS`. |

Run with the node binary pinned by the platform repository (`node_modules/node/bin/node`). The registry needs no network, clock or storage.
