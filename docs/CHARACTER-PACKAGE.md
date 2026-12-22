# Rich character packages (review and the intake port)

Board task T222: the pure, bounded reader and structured preview for a producer package (Cosmogenitor T415 authored profile bundle,
`cosmogenitor/bundle/0`). **Nothing in this module writes, admits, shows a UI or claims a runtime.** The local writer is `docs/CHARACTER-STORE.md` (store, lock,
concurrency and crash tests); the review UI is `docs/CHARACTER-UI.md`, proved in a real browser (`node scripts/e2e.mjs characters`, the lifecycle and
concurrency suites). The simple `{id,name,prompt}` preset (`#preset=`, `docs/PRESET-IMPORT.md`) is a different, unchanged route; a package is never reduced to it.

## API (`chat/characters/character-package.mjs`)

| Function | Does |
| --- | --- |
| `checkPackageFileSize(size)` | the chosen file's size, before it is read |
| `reviewCharacterPackageFile(text, options)` | file route: bounds, then the producer's full validation, then the candidate |
| `readCharacterFragment(hash)` / `reviewCharacterPackageFragment(hash, options)` | `#character=<base64url>` link route; `null` when the address holds no package |
| `encodeCharacterFragment(text)` | builds such a link (senders, tests) |

Result: `{ ok: true, candidate }` or `{ ok: false, code, message, errors? }`; a refusal never carries a partial candidate.
Options: `purpose` (`fresh` default, `copy`, `update` + `targetIndividualId`), `subjectId` (needed when the package does not select exactly one
subject), `crypto` (Web Crypto; the global by default), and the trusted local adapters `openExternal` + `hasherFactory` for external bytes.

## Limits (checked before any JSON or byte work)

* **File:** 1,399,128 bytes (the producer's own bound: 1 MiB metadata + 256 KiB inline bytes as base64 + slack); checked as a file size, then as string
  length and UTF-8 bytes. Producer fixed limits apply inside (256 records per collection, 64 aspects per subject, 64 KiB per inline asset, 256 KiB inline total,
  8192 characters per prose field).
* **Fragment:** the whole fragment is measured first (at most 65,536 + 512 characters when it names `character=`; a long fragment that does not name it is
  somebody else's and is left alone), then the value (65,536 base64url characters = 48 KiB decoded). A fragment carries **metadata only**: any asset that is not
  `missing`, or that carries data, refuses. A name-only package (Pip, about 15 KB) fits; Neri and Bex, whose bytes are inline, do not. Bytes never travel in an address.
* No URL is ever fetched. External bytes are read only through the caller's `openExternal` and hashed through the caller's `hasherFactory`; without them refuses `external-bytes`.
  The stream is read once: while the producer verifies it, bounded copies of exactly those chunks are kept (a source that reuses its buffer cannot change them) and the second
  producer pass reads the kept bytes. A resource is `verified-external` only when `resourceBytes(hash)` returns them (`retained: true`).

## What is verified (by the vendored producer code, not by advertised versions or hashes)

Safe JSON with duplicate-key refusal, exact envelope fields, the bundle root hash, byte size and SHA-256 of every inline/external asset, the record manifest and
dependency closure, protected definitions compared whole with the shipped ones (a weakened schema with a recomputed root refuses `profile-version`), declared
value versions, authored semantics (audiences, derivations, conditions, undeclared media), and the receiving projection, which reopens and reverifies the package.

## The candidate

`candidate` is deeply frozen, memory only (`persisted: false`, `admissionReady: false`, `runtimeReady: false`):

* `transport` (format, root, visibility, audience, selection, size), `subject`, `design` (design id, revision, author and the producer's candidate id: **unverified source claims**),
* `preview.name` / `preview.instructions`: the producer's plain projection, checked with the simple importer's text rules,
* `capabilities`: `text` (ready), and per owner `lore` (T429), `guidance` (T442, with the declared adapters), `prepared` (T455), `presentation` (T444), `media` (T456),
  `evidence` (T428/T418) and `other` (unknown optional meanings): `retained-structured` with `executionReady: false`, or `absent`,
* `structured.<capability>`: the exact aspect values, claims and scope, usable later; **never appended to the prompt**,
* `omissions`: the producer's named optional omissions, unchanged; `resources` (status `verified-inline`/`verified-external`/`missing`, required, text/media preview);
  `resourceBytes(hash)` returns a copy of verified bytes,
* `unverifiedSourceClaims`: evidence entries with their individual/run/participant assertions, always `verified: false`, `authority: 'none'`,
* `package`: the verified content (dependency subjects included), definitions, receipts and support report,
* `source`: the complete verified original transport as plain JSON (`{ format, root, envelope, bytes }`: the bundle envelope with its record and asset manifests, minus inline data, and every retained
  resource's exact bytes in base64); `reopenCharacterSource(source, { subjectId })` verifies it again through the producer validators and `bundleTextFromSource` rebuilds the bundle text,
* `individual`: `individualId: null`. A local id is made by the local store at admission; no source id, name, design id, preset id or hash selects a life.

## Refusals (all before any partial result)

Required aspect or profile this version does not consume (`required-aspect`, `required-profile`), required bytes missing (`missing-resource`), unknown or
incompatible versions or definitions, byte/root mismatch, malformed/oversized/deep/duplicate-key input, unknown fields, and any purpose other than `fresh`, `copy`
and `update` (`continue`, attach, host movement, report-memory, archive restore: `purpose`, refused before the package is read). Optional unsupported meanings
are named omissions, not errors.

An agent exported by Cosmogenitor (`cosmogenitor:agent-v1`, T3328) marks that part as required, so it is refused with `required-aspect` and never added as an
ordinary character. This app has no reader for it: its purpose, inputs, outputs, tools and requested permissions cannot be used here. Tools and permissions in
such a file are requests; a host that supports agents must decide on them itself.

## The intake port (`chat/characters/intake-port.mjs`)

A package reaches review through ONE route-independent door, `reviewIntake({ source, subjectId?, purpose?, targetIndividualId?, crypto?, openExternal?, hasherFactory? })`
(board task T222's architecture scope: "an intake port accepting a resolved immutable resource from file, private store, public/private catalog or peer
distributor; source location does not change admission or create a continuing individual"). `source.kind` says where the resolved package came from:

| kind | the caller supplies | notes |
| --- | --- | --- |
| `file` | `{ text }` | a chosen package file (wired: Import character…) |
| `catalogue` | `{ text }` | a package a chosen catalogue gave (T707: a discovery listing's rich package, `chat/assistant/resource-open.mjs`, through `characters.reviewListed`; admission does not change) |
| `peer` | `{ text }` | a package a chosen peer offered (`chat/characters/peer-offers.mjs` is its caller, T1643; admission does not change) |
| `link` | `{ hash }` | an address fragment (`#character=`): **a link carries no bytes**, so only a package without resources is accepted; one with resources refuses as `fragment-assets` and says to open the file (this is the property of an address, stated, not hidden) |
| `store` | `{ stored }` | a saved record's own source, reopened through the same validators (Details, Make a copy); the bytes it holds are the only bytes it can use |

What the port guarantees (`tests/character-intake-port.test.mjs`): the **same package text** through `file`, `catalogue` or `peer` gives the **same review**, the same
refusals and the same stored meaning; the kind is **provenance only** (`candidate.intake = { kind }`), never part of a stored record, never an identity, authority,
standing or purpose, and a source never selects, matches or continues a saved character (a local individual id is still made by the local store). An unknown kind
refuses (`source`). A future catalogue or peer caller must supply a resolved package text (and, for external resources, its own `openExternal` and `hasherFactory`:
the port never fetches an address) and nothing else; admission, review and the store do not change.

A package that selects **more than one character** is refused by the reader with the options (`subject`); the UI shows a plain chooser and re-reviews the one the
person picks (`subjectId`); nothing is saved until the person presses Save.

## The producer code

The producer's validators are not copied into `chat/characters/`. They come from the shared package `authored-profiles` (owner Cosmogenitor), which PLC
holds read-only in `vendor/authored-profiles/`, pinned by exact version and SHA-256 in `vendor.lock.json` (1.2.0 when this was written; `tests/vendor-lock.test.mjs`
fails when any vendored file is edited, added or removed). `chat/characters/character-package.mjs` imports only the package's **neutral entry**
(`openAuthored`, `receivingFixture` and `LIMITS` from `vendor/authored-profiles/neutral/rich.mjs`), whose import closure names no other project or web address,
so a copy made for others can ship it. Change the producer code in the package's own repository and re-pin it; never edit it here (`docs/AGENTS-REFERENCE.md`).

`tests/fixtures/characters/` holds the three real bundles (`examples/`), the producer's receiving fixtures (`fixtures/`), the protected definitions
(`definitions.v1.json`) and the original CC0 fixture resources (`resources/`, `NOTICE.md`). The first test in `tests/character-package.test.mjs` fails when an
example bundle or a resource file differs from the one in the pinned package (`vendor/authored-profiles/authored-profiles/examples`, `.../resources`), and
the resource files are also checked against the hashes in `resources/manifest.json`. The older `chat/characters/vendor/t415/` copy (eight modules and a
`SOURCE.json`, source commit `de5e9231`) no longer exists; some test headers still say "T415" for the producer's authored-profile format, which is the same format.

## Tests

`node --test tests/character-package.test.mjs`: all three real bundles against the producer's receiving fixtures; structured retention and byte retention;
byte, root, definition and version tamper; false required capabilities; missing required/optional bytes; external adapters; purposes; bounds and unsafe input;
fragment route; no network, storage or eval. No shared state is written, so no concurrency test belongs to this phase.

### Attributed audio

Open a saved character's details to play audio declared as `prepared-audio`
in its subject's `authored:media-v1` aspect. The controls show the saved name,
package fingerprint, declared author, licence and accessible alternative. The
media profile declares an alternative rather than a transcript. A cue whose
alternative says it contains no words stays a cue. A caller that has separate
supplied transcript text can display it alongside the verified recording.

Playback accepts mono 16-bit PCM WAV from 8 to 48 kHz, up to 120 seconds and
12 MiB. It checks the declared byte length and SHA-256 before scheduling any
samples. Files stay in the existing character store. Playback adds no saved
state or network resource lookup.

Replies visible to the person in Take turns offer a separate Listen action.
Those words come from the reply event. The selected downloaded voice makes
the audio on the device. If the browser blocks playback or the voice is
unavailable, the person can retry or choose the system voice explicitly.
Closing the view, changing conversation or voice, or starting another speech
action ends playback. Press Play again to repeat an utterance.
