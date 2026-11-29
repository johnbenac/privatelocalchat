# Resource profile 0: rules (draft 0.1.0-draft.7)

**Draft for review. PROVISIONAL and platform-owned. Not a Cyberplanetary standard.** Every name here (the format id
`cosmoshot/resource-profile/0`, the `provisional/cap/...` capability ids in fixtures, the class names) is provisional so
that SYS-RESOURCE (T829) can adopt, map or replace each one; the crosswalk in section 8 is what makes a later rename a
mapping and not a break. Task T783. Owner: platform. Inputs read: T415/T253 content contract, T208 provider contract,
T437 meanings, T452 format 2 (draft.7), the `model-runtime` manifest and Cosmogenitor's three model manifests.

`validate.mjs` is the normative text. `schema.json` is shape only. `check.mjs` and `existing.mjs` are the checks.

**Draft.7 is a delta on draft.6** (T813's model manifests and devops' T977 component descriptor). It changes ONE existing rule and adds optional members and one function; every draft.6 descriptor that does not use them still validates. (1) Artifacts are unique by (role, name), not by role: a model with many weight shards, or a component with one artifact per file, lists them all (a nameless artifact is the pair (role, absent), so two nameless artifacts of one role are still refused). (2) `rights` gains the terms a person is shown BEFORE a download is offered: `redistribution`, `gated`, `acceptance`, `ownerUrl`, `useRestrictions`, `copyleft` and `source` (section 12). (3) `entryPoint`, `state` and `secrets` describe a thing that runs, allowed for `application-code` and `service-capability` only (section 13). (4) `checkTree` is the byte check of a descriptor against a tree somebody measured (section 14). Closure, identity, projection and every other rule are unchanged; `second-impl/closure.py` is unchanged and still agrees byte for byte.

**Draft.6 is a delta on draft.5** (cyberplanetary's re-read). It changes what counts as the same resource: `mediaType` is now part of an
artifact's identity (an input that differs only in `mediaType` is no longer `sameResource`, and is an `idConflicts` conflict). It also
removes a circular sentence about who mints an id and a contradiction about renaming `locations`. Nothing else changes. Draft.5 is
what T784 and T785 were told they may ship against; they decide when to move. Earlier drafts stay as reviewed archives.

## 1. What this is and is not

A profile is a **separate descriptor document** that points at existing resources by logical id, revision and SHA-256.
It adds no field to `cosmogenitor/content/0`, a bundle, a provider declaration or a discovery feed, and replaces none of
their validators. It does not fetch, execute, install, route or publish anything, and it needs no directory, account or
network. It carries no credential, price or credit meaning.

## 2. Four identities, never derived from each other

| Identity | Field | Rule |
| --- | --- | --- |
| Logical id | `resource.id` | `resource:`, `app:` or `service:` plus a lowercase name. Never a digest and never containing one. Never `subject:` or an individual id. Its `:` means it cannot collide with a T452 listing id. |
| Revision | `resource.revision` | A short label the publisher chose. Never a digest. Not a runtime or schema version. |
| Byte digest | `artifacts[].sha256`, `bytes` | Exact lowercase SHA-256 of the exact bytes, with the size. `sha256:`-prefixed values are refused. **An artifact digest is the hash of real bytes.** A value an owner computes over a structure (for example Cosmogenitor's package digest over its manifest) is not an artifact digest and must not be listed as one; list the real files instead (section 8). The validator cannot know which a digest is; `existing.mjs` checks it for the real fixtures. **Spelling:** this draft's one canonical spelling is 64 lowercase hex, and the prefixed form is refused so two spellings of one digest can never sit in one profile. Cyberplanetary spells a digest `sha256:` plus the same hex; `fromCpDigest` and `toCpDigest` are the stated conversion and a consumer converts at the boundary. |
| Location | `locations[]` | Where bytes or a service can be reached: `https-url`, `endpoint` or `origin`. Not identity. |

**`locations` here is not T208's `location`.** T208's `location` is a provider class (`device`, `lan`, `own-endpoint`,
`external`, `platform`, `peer`). `locations[]` here is only where bytes or a service can be reached. The field is called `locations` and stays so: in the Cyberplanetary family `source` means a qualified producer of records, so `sources` would collide (section 11).

Two descriptors with the same id, revision, kind, class and artifacts (role, digest, size and `mediaType`) are **the same resource** whatever their
locations, labels or catalog text (`sameResource`). Identity here is the digest and size; a SHA-256 collision is outside the model. So two distributors can serve identical bytes without either becoming
the semantic authority or the runtime host.

**Matching an owner's original id.** An owner's id may not fit the grammar (Cosmogenitor's `SpeechT5-CMU-SLT-q4-q8` is neither
lowercase nor namespaced). The descriptor id is then a lossy rewrite. The original id is recorded in the `t208` (or other)
crosswalk `ref`, and matching is by that reference or by digest, **never by case-folding or guessing**. The validator checks only that a `ref` is non-empty text; it cannot check that the original id is in it. `existing.mjs` checks that for the real fixtures. The descriptor id is this contract's own name for the resource and is not the owner's id.

**One (id, revision) is one artifact set, and who mints an id.** A logical id and revision identify exactly one artifact set (kind,
class, and the role, digest, size and `mediaType` of every artifact; an artifact's `name` is a label and is not identity). A second descriptor that uses the same id and revision with a different
set is a **conflict**, not a second resource, and a consumer reports it (`idConflicts` returns the id, revision and each variant's
digests, in a stable order). `idConflicts` is a helper: **nothing in this contract makes a consumer call it.** A consumer that holds more than one descriptor for one id and revision should; a consumer that holds one never learns of a conflict elsewhere. In `checkClosure` a held copy with a different digest is already reported as `mismatched`. Two descriptors with the same bytes and different locations are not a conflict. The validator **cannot**
say who may mint an id: `resource:name` carries no owner or namespace, so two distributors can claim one id. This draft binds no owner to an id: nothing in a descriptor proves who published it, and a party that publishes first is not thereby the owner. A consumer that sees a conflict must settle it by a trust relationship this contract does not supply, for example receiving the descriptor directly from the party it already trusts for that resource. Ownership and authority belong to the identity and authority work (SYS-AUTH and the SYS-RESOURCE mapping), not here.
So A3 holds for identical bytes: it does not decide between conflicting claims.

## 3. Kind is hard and checkable

`kind` is `inert` or `executable`. `authored-data`, `derived-data` (generated or rendered public data such as a published feed) and `record-checkpoint` can only be inert; `application-code` can only
be executable; `model-resource`, `workflow-procedure` and `service-capability` can be either. An executable must carry at
least one artifact (the exact bytes that run) and a `runtime` `{engine, version}`.

**`inert` with a `runtime` is the weights and workflow case.** Inert means the bytes are data and have no code path of their
own; it does not mean nothing runs them. Model weights and declarative workflow definitions are inert, and `runtime` names the
engine that consumes them. Only an executable's own bytes are code. A resource that cannot be told apart from code by its
bytes must say `executable`.

`checkClosure` with `pinnedExecutables` refuses any executable whose digest is not pinned, for the resource's own artifacts
and for every dependency the descriptor declares executable (section 5).

## 4. Capabilities

`requires` lists capability profiles the resource asks of a consumer (`profile`, `version`, `required|optional`). The
consumer's own supported set is supplied separately to `checkClosure`, so the answer is the difference: both sides are
declared, neither is inferred.

## 5. Dependencies and the closure report

A dependency entry is `{id, revision, sha256, bytes, kind, need}` plus optional `role` and `name`:

- `bytes` is required so a truncated copy is refused cheaply. `kind` is required: **the descriptor says what it expects**, so
  the pin check never depends on the held entry volunteering a kind (draft.1 failed open there).
- `role` names one file inside the dependency (a tokenizer, a worker import). A role makes the exact file the unit of the
  report. Two entries with the same id and revision and different roles are different dependencies.
- `name` is a readable relative path for messages: safe segments only, no `.` or `..` segment, no leading or doubled slash,
  no backslash. It is a label, never identity.
- `need` is `required`, `optional` or `optional-remote`. `optional-remote` is a capability reachable only over a network; if
  it is absent the consumer declares it unavailable and the profile still passes.

`checkClosure(doc, {available, supportedProfiles, supportedRuntimes, pinnedExecutables})` returns, offline and sorted by id,
revision, role, digest (two runs give the same bytes):

| List | Meaning | Blocks `ready` |
| --- | --- | --- |
| `missing` | a required dependency is not held | yes |
| `mismatched` | a held copy has another digest (`expected`, `found`) | yes, even if another copy is correct |
| `sizeMismatch` | right digest, wrong size (`expected`, `found`) | yes |
| `kindMismatch` | the held entry states a kind that disagrees with the descriptor | yes |
| `kindUnconfirmed` | pins were supplied and the held entry does not state its kind | yes |
| `unpinned` | an executable (own artifact or dependency) is not among the pins | yes, only when pins are supplied |
| `unsupportedRequired`, `unsupportedRuntime` | the consumer lacks a required profile or the named engine | yes |
| `optionalMissing`, `unavailableRemote`, `unsupportedOptional` | optional things that are absent | no |

**A descriptor cannot switch the pin check off.** When `pinnedExecutables` is supplied the consumer must state the kind of every held entry. A held entry that states a kind the descriptor does not expect is a `kindMismatch`; one that states none is `kindUnconfirmed`. Without it, a descriptor could declare an executable `inert` and skip the pins. When no pins are supplied no kind is demanded. The consumer's stated kind is the authority: the validator cannot know what bytes really are, so a consumer that states the wrong kind defeats the check.

**Exact entry shapes.** Every entry is a JSON object with exactly these members (`role` appears only when the dependency has one):

| List | Entry members |
| --- | --- |
| `missing`, `optionalMissing`, `unavailableRemote` | `id`, `revision`, `role`?, `sha256`, `bytes`, `kind` (the descriptor's expectation) |
| `mismatched` | `id`, `revision`, `role`?, `expected` (descriptor digest), `found` (held digest); one entry per bad held copy |
| `sizeMismatch` | `id`, `revision`, `role`?, `sha256`, `expected` (descriptor bytes), `found` (held bytes) |
| `kindMismatch` | `id`, `revision`, `role`?, `sha256`, `expected` (descriptor kind), `found` (held kind) |
| `kindUnconfirmed` | `id`, `revision`, `role`?, `sha256`, `expected` (descriptor kind) |
| `unpinned` | `id`, `revision`, `role`?, `sha256`. For the resource's own executable artifacts, `id` and `revision` are the resource's, there is no `role`, and `sha256` is that artifact's. |
| `unsupportedRequired`, `unsupportedOptional` | `profile`, `version` |
| `unsupportedRuntime` | `null`, or `engine` and `version` of the descriptor's runtime |

**Supplied or not.** `available` and `supportedProfiles` default to empty. For `supportedRuntimes` and `pinnedExecutables` a member that is
absent or `null` means **not supplied** (no runtime check, no pin check, and no kind demanded of held entries), while an empty list
means **supplied and empty** (a named runtime is then unsupported, and every executable is unpinned).

The report is `ready` plus those ten lists plus `unsupportedRuntime`. Lists of entries with `id` are sorted by `id`, then `revision`,
then `role` (empty when absent), then `sha256` (else `expected`), then `found` as a string, all compared by code unit; the two
`unsupported` lists are sorted by `profile` followed by `version` concatenated. Held copies are judged in this order for each
dependency: a different digest is `mismatched`; else a different size is `sizeMismatch`; else a stated kind that differs is
`kindMismatch`; else, with pins supplied, an unstated kind is `kindUnconfirmed`; else the copy is good. A dependency with no held copy
goes to `missing`, `optionalMissing` or `unavailableRemote` by its `need`. After the copies are judged, if any copy was good, the
dependency is executable and pins were supplied and its digest is not among them, it is `unpinned`. An executable resource's own
artifacts not among the pins are also `unpinned`. A required profile or optional profile the consumer does not support goes to the
matching `unsupported` list; a runtime is checked only when the consumer supplies `supportedRuntimes`.

Every held copy is judged. Two held copies of one id, revision and role are both checked, so a bad copy cannot hide behind a
good one in either order. Identical copies are harmless.

## 6. Private metadata and the public projection

`catalog.private` is any bounded plain JSON object (depth 8, no prototype keys, at most 16384 characters of serialized JSON, keys and punctuation included) and never leaves the
descriptor. `catalog.public` has only `title`, `summary`, `tags`. `locations` are private unless marked `public: true`
(https or origin, no query). `projectPublic` returns only identity fields, digests, `requires`, `rights`, the public text and
public locations. Public text that repeats a private location is refused. Audience declarations do not authorize
disclosure; the publishing owner does.

## 7. Locations carry no secrets

A **public** location (`public: true`) also may not be loopback, private, link-local or unspecified, `localhost`, `*.local`, `*.internal`, or an IPv6 loopback, unique-local or link-local literal (decimal and other IPv4 spellings are normalized first), so a consumer that fetches one cannot be steered at its own machine or network. A private location may be a LAN address.

Locations must be `https`, with no user information, no fragment and no credential or signed-grant query field
(`sig`, `signature`, `token`, `secret`, `key`, `X-Amz-*`, `X-Goog-*` and similar). An `origin` has no path. This follows
T208's endpoint boundary and is not a general secret scanner.

## 8. Describing an owner's manifest without inventing bytes

An artifact is either real bytes with a real SHA-256, or it is not an artifact. Owners differ:

- A preset whose manifest declares one weights file (Cosmogenitor's `model-preset/0`, `manifest.sha256` is that file's hash):
  the descriptor has a `weights` artifact with the declared bytes and sha256, plus a `preset` artifact for the preset JSON file.
  Shards stay in the owner's manifest.
- A package manifest whose package digest is a composite (Cosmogenitor's `browser-model-package/1`, where `sha256` is a digest
  over the manifest structure and `bytes` is a sum of file sizes): **nothing downloadable has that hash**, so it is not an
  artifact. The descriptor has a `manifest` artifact (the manifest file itself) and one artifact per real file, with the file's
  `role`, `sha256`, `bytes` and its `name` (the manifest `path`). Roles are the manifest's own and are unique. Shards stay in the
  manifest and are not copied here.

A dependency whose descriptor names a `role` is satisfied only by a held file with that role: a held entry without the role is a different key and the dependency is `missing`.

A dependency on one file inside such a package uses `role` and the file's real digest. A consumer verifies bytes only against
real artifact digests.

## 9. Crosswalk to existing contracts (partial correspondence is stated, not hidden)

| System | Existing meaning | Correspondence |
| --- | --- | --- |
| T415 asset (`cosmogenitor/content/0`) | `id`, `mediaType`, `sha256`, `size`, `availability` (`local/remote/missing`), optional `representation` and `source`; subject ids namespaced and never `sha256:` | Digest and size exact. Availability is storage state and is not carried here. Subject ids are never resource ids. |
| T208 model binding | `model {id, revision}`, provider id and location class | Logical id and revision correspond to model id and revision (the original id goes in the crosswalk `ref`). T208's provider location classes are `device`, `lan`, `own-endpoint`, `external`, `platform`, `peer`; `locations[].kind` here is `https-url`, `endpoint` or `origin`. Different vocabularies for different things. Partial. |
| T437 families | seven authored families as semantic identifiers, not wire kinds | A family names a meaning; a profile names a resource. Never put a profile id in a family. Partial. |
| T452 format 2 resource entry | `content {url, sha256, bytes, version}`, `rights.license`, closed compatibility claims, listing `id` project-scoped | Digest and size exact. Logical id does not exist in format 2 (the listing id is another thing). `content.version` is the publisher's string for those bytes, treated as `revision`. `content.url` is one location only. Join on `sha256` plus `bytes`; an optional `(project, id, content.version)` reference is allowed, never required. Partial. |
| `model-runtime` manifest (`runtime/providers/production-runtime.json` in the model-runtime package) | `files{name: {bytes, sha256}}` plus build id | Digest and size exact; location separate; the logical id is supplied by the descriptor. |
| Cosmogenitor model manifests | `browser-model-package/1` and `model-preset/0` | Section 8. Partial: shards stay in the owner's manifest; a composite package digest is not carried as an artifact. |
| Cyberplanetary digest identifiers (CP 0010 asset digest, AgreementRef) | `sha256:` plus 64 lowercase hex | Same hash, different spelling. This draft's canonical form is the bare hex; `fromCpDigest` and `toCpDigest` convert. SYS-RESOURCE will fix one spelling and may choose the prefixed form so a later algorithm is not a break. |
| CP 0003 linked resources, CP 0009 resource records and chunk manifests, CP 0010 assets | manifest of at most 100 entries and 32 MiB each (CP 0003); chunk manifests (CP 0009); assets of at most 4 MiB resolved only against the one derived origin, no fallback origin, redirects refused (CP 0010) | **No fixture exercises these.** A descriptor can name the bytes of one such resource by digest and size, but it carries none of their limits, origin rule or chunking. Cyberplanetary offered real fixtures. Not covered. |
| Public feeds and presets (aiofourown, Sonalon, Cosmogenitor) | format 2 and v1 feeds, plain presets at immutable CDN paths | Real fixtures pin a dated copy's digest and size (`snapshots/`). The live URL is the authority and may serve newer bytes; a new snapshot is a new revision of the same logical feed. Feeds are `derived-data`. Sonalon's feed file has no ledger head or build id inside it (those are bound into its build id), so a descriptor of the file cannot show them. aiofourown's reader endpoint says `v1` but gained an additive `resources` array on 2026-11-18, and its pin table is internal and not served, so no descriptor can cite it. |

## 10. Versions and what no check proves

The format id changes only for a breaking change once a profile is accepted. Until T783 is accepted, drafts are versioned folders
(`0.1.0-draft.N`) kept as reviewed archives. T784 and T785 may read a draft pinned to a named commit and must not ship against an
unaccepted draft.

The validator checks structure, coupling and the closure arithmetic. It does not fetch bytes, verify a digest against real bytes,
verify a licence, authenticate an owner, or prove a model runs. A digest in a descriptor is a claim until the storage layer
verifies bytes. There is no shared-state writer in this contract, so no concurrency test applies to it.

## 11. Not in T783

- **Provenance and rights.** The descriptor carries no author, distributor or custodian, and `rights` is declared text that appears
  in the public projection. SYS-RESOURCE separates identity, revision, digest, location, provenance, licensing and attribution, and
  disclosure authority; this draft has the first four. The rest are for the SYS-RESOURCE work (CP 0018), not this task.
- **Large resources.** Shards stay in the owner's manifest. There is no chunked or resumable acquisition, so this draft makes no
  claim about large weights beyond naming their real files and digests; chunk manifests and resumable transfer are CP 0018's.
- **Other kinds of location.** `https-url`, `endpoint` and `origin` only. File, local and peer-provided bytes and optional encryption
  come later.
- **Capability profile ids** (`provisional/cap/...` in fixtures) are opaque strings with no definition. A consumer can name a profile
  it cannot interpret. The family will define them.
- **One implementation.** There is one validator. See ACCEPTANCE for the second implementation, if any, and its limits.
- **Names.** "Resource profile" collides with the Cyberplanetary kind and concept `profile` (a specification selecting bases): this
  descriptor is not that. The format id `cosmoshot/resource-profile/0` is provisional and Cyberplanetary plans to replace it with a
  family-defined agreement identifier, so renaming it here would break fixtures for no benefit; capability profiles stay profiles.
  `locations` keeps its name: in the Cyberplanetary family `source` means a qualified producer of records.

## 12. Terms (draft.7)

`rights` may carry, besides `licence` and `attribution`: `redistribution` (`allowed`, `allowed-with-notice`, `user-supplied-only` or `forbidden`), `gated` (boolean), `acceptance` (`{required, summaryText, termsUrl}`), `ownerUrl` (https, no credentials, no fragment), `useRestrictions` (up to 16 statements) and `copyleft` (boolean) with `source` (where the corresponding source is). They are data a consumer renders to the person BEFORE any download is offered; the validator never fetches anything. Rules: `gated: true` needs `acceptance.required: true` (`gated_needs_acceptance`); an acceptance that must be given names its terms (`acceptance_needs_terms_url`); `copyleft: true` needs a `source` (`copyleft_needs_source`); `redistribution: forbidden` refuses any `public: true` location (`forbidden_redistribution_public_location`). A weight whose licence forbids bundling is a user-supplied slot of the consumer, not a silently dropped artifact: this contract only states the term.

## 13. Things that run (draft.7)

`entryPoint` is `{kind: container, image, port?}`, `{kind: process, command[], port?}` or `{kind: static, root}`; any other member for a kind is refused (`bad_entry_point`). A static `root` is a safe relative path (the same safe segments as an artifact name) OR exactly `"."`, which means the package top (devops, T790: a real package whose files sit at its top); `..`, an absolute path, a backslash, an empty segment and any path with a `.` or `..` segment inside it stay `bad_entry_point`. `state` is `{singleWriter, writer?, concurrency?, locations[]}`: a single-writer state names its writer (`state_needs_writer`); a component with no state says `locations: []`; each location is `{name, path, kind: sqlite|directory|object|browser-store, backup, restore}`. A `browser-store` is data the PERSON'S BROWSER keeps for one origin (an IndexedDB database, a Cache API store, an OPFS directory): `path` is the store's name, `backup` and `restore` say how the person exports and imports it, and a single writer is named as the person's browser tabs of one origin (devops, T790: a static app whose whole state is in the browser had no honest descriptor). `secrets` is a list of `{name, reference, usedBy}` where `reference` is `k8s-secret://`, `file://` or `env://` followed by a name: a value, token, key or password member is refused (`secret_value_refused`) and any other reference is `secret_not_reference`. The three blocks on any other class are `block_not_allowed`.

## 14. The byte check against a tree (draft.7)

`checkTree(doc, found)` takes what a caller measured, `[{name, bytes, sha256?, linked?}]`, and returns `{ok, changed, missing, extra, linked, duplicates, unnamed}` sorted by name. EVERY copy of a name is read: a linked copy is reported in `linked` whatever its position, and a name found more than once is `duplicates` and refused, even with identical copies. A consumer must run `checkClosure` before treating a descriptor as ready. Only named artifacts can be checked (`unnamed` counts the rest). A file without a digest is compared by size only. A linked file (symlink or hard link) is reported and never trusted. The function reads nothing itself and works for any class that has artifacts.

## 15. Codes, paths and bounds of the draft.7 rules (stated after the second implementation was written from this text alone)

An issue is `{code, path, message}`; `path` is a JSON Pointer from the document root (for example `/artifacts/0/role`, `/state/locations/1/kind`, `/rights/acceptance/termsUrl`), `''` for the document itself. A verdict is `valid` when no issue is raised. Codes:

| Where | Code |
| --- | --- |
| two artifacts with the same (role, name); a nameless artifact is (role, absent) | `duplicate_artifact_role` |
| any malformed `rights` member or malformed `acceptance` member (type, enum, length, URL) | `bad_rights` |
| an unknown member of `rights`, of `rights.acceptance`, of `entryPoint`, of `state`, of a state location or of a secret entry | `unknown_field` (the draft.6 code) |
| `gated: true` without `acceptance.required: true`; `acceptance.required: true` without `termsUrl`; `copyleft: true` without `source`; `redistribution: forbidden` with a `public: true` location | `gated_needs_acceptance`, `acceptance_needs_terms_url`, `copyleft_needs_source`, `forbidden_redistribution_public_location` |
| `entryPoint`, `state` or `secrets` on a class other than `application-code` and `service-capability` (one issue per block present) | `block_not_allowed` |
| any other wrongness of `entryPoint` (not an object, kind, port, image, command, root, or a member that does not belong to its kind) | `bad_entry_point` |
| `state` not an object, `singleWriter` not boolean, `locations` missing, not an array or over 64, a location not an object, its name, path, kind, backup or restore wrong | `bad_state` |
| `singleWriter: true` without a non-empty `writer` | `state_needs_writer` |
| `secrets` not an array or over 64, an entry not an object, its name or `usedBy` wrong | `bad_secrets` |
| a member of a secret entry named `value`, `token`, `secret`, `password`, `key` or `credential` (compared in lower case) | `secret_value_refused` (instead of `unknown_field` for that member) |
| a `reference` that is not `k8s-secret://`, `file://` or `env://` followed by 1 to 200 characters without whitespace | `secret_not_reference` |

TEXT LENGTHS (characters, from `validate.mjs`; a value is a non-empty string within its bound, an empty string is a malformed member; written down on devops' request, T790, so a second reader needs no code):

| member | bound | member | bound |
|---|---:|---|---:|
| `resource.label` | 120 | `entryPoint.image` | 300 |
| `rights.licence`, `rights.attribution` | 200 | `entryPoint.command[]` entry | 256 (1 to 64 entries) |
| `rights.source` | 500 | `entryPoint.root` | a safe path, at most 200, or `.` |
| `rights.acceptance.summaryText` | 2000 | `state.writer` | 200 |
| `rights.useRestrictions[]` entry | 1000 (up to 16 entries) | `state.concurrency` | 300 |
| `runtime.engine`, `runtime.version` | 64 | `state.locations[].name` | 80 (no control characters) |
| `catalog.public.title` | 120 | `state.locations[].path`, `.backup`, `.restore` | 300 |
| `catalog.public.summary` | 500 | `secrets[].name` | 80 (no control characters) |
| `catalog.public.tags[]` entry | 32 (up to 16 tags) | `secrets[].usedBy` | 120 |
| `crosswalk[].ref` | 256 | `crosswalk[].note` (a partial correspondence) | 300 |

`secrets[].reference` has no length bound of its own: it must match `k8s-secret://`, `file://` or `env://` followed by a name.

Everything above a bound is refused with the code of its member (`bad_label`, `bad_rights`, `bad_runtime`, `bad_entry_point`, `bad_state`, `bad_secrets`, `bad_public`, `bad_crosswalk`). Both validators agree on every number (devops tested N accepted and N+1 refused).

Bounds: a port is an integer from 1 to 65535; image, root, command entries, writer, concurrency, backup, restore and `summaryText` are non-empty strings within their stated lengths (an empty string is a malformed member); a `command` has 1 to 64 entries of 1 to 256 characters; a state location `name`, a secret `name` and a state `path` are readable labels of 1 to 80 characters (the path up to 300), with no control characters in a name; `useRestrictions` has up to 16 statements; `ownerUrl` and `termsUrl` are `https` URLs without credentials or fragment, up to 500 characters.

`checkTree(doc, found)` returns `{ok, changed, missing, extra, linked, duplicates, unnamed}`: `changed`, `missing`, `extra`, `linked` and `duplicates` are arrays of artifact (or file) NAMES sorted ascending; `unnamed` is the number of artifacts without a name; `ok` is true exactly when `changed`, `missing`, `extra` and `linked` are all empty. A found file with no `sha256` is compared by size only. An invalid descriptor makes it throw a `Refusal`.
