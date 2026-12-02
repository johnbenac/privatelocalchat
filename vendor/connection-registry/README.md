# connection-registry

The accepted **T784 portable connection registry** and the **T783 resource-profile validator** it imports, as one versioned package that
applications vendor read-only. Owner: the platform team. Licence: AGPL-3.0 (`LICENSE`). **Provisional and platform-owned; not a Cyberplanetary standard.**

A connection registry is a pure state machine: connections to providers in eight roles (identity-contact, compute, data-feed, catalog,
blob-store, distributor, rendezvous, relay), explicit route choices, standing grants and refusals bound to a role, a destination and a scope, one
decision when the destination or scope changes, secret references instead of secrets, mirrors for distributors, import and export that carry no
credential and no consent. Read `connections/0.1.0-draft.4/RULES.md` first, then its `README.md` and `ACCEPTANCE.md`.

## What is here

| Path | What it is |
| --- | --- |
| `index.mjs` | The entry point: re-exports the registry, the directory store and the T783 validator. |
| `connections/0.1.0-draft.4/` | The T784 accepted draft, **byte-identical** to `contracts/connections/0.1.0-draft.4` at platform commit `1c3222d` (rules, reference implementation `registry.mjs`, `file-store.mjs`, fixtures, Cosmogenitor's endpoint vectors, checks, a second implementation of `decide`). |
| `resource-profiles/0.1.0-draft.6/` | The T783 accepted draft, byte-identical to `contracts/resource-profiles/0.1.0-draft.6` at the same commit. The registry imports its validator by the relative path `../../resource-profiles/...`, which is why the layout is kept. |
| `PACKAGE.json` | Name, version, owner, licence and the exact source commits. |
| `tests/package.test.mjs` | The package's own tests (`npm test`, Node 22 or newer, nothing to install). |
| `docs/CONSUMING.md` | How an application vendors it, pins it and checks for drift. |

## Use

    import {createRegistry, apply, decide, resolveSources, exportRegistry, importRegistry} from './vendor/connection-registry/index.mjs';

Vendored copies are **read-only**: nobody edits them. A change is a new draft in the platform repository, accepted by taskboard, and a new
version of this package. The two accepted trees are never edited here.

## Limits, as accepted (T784 `ACCEPTANCE.md`)

Implemented as a reference; the second implementation covers `decide` only; the invitation path is proved under T792, not here; no independent
model review of drafts 2 to 4; the formal CP 0000 review was not run; the registry checks the spelling of a host, not where a `.local` or
`.internal` name resolves. T785 (invocation) is a different contract and is not in this package.
