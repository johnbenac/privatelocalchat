# Portable connections: rules (draft 0.1.0-draft.4)

**Draft for review. PROVISIONAL and platform-owned. Not a Cyberplanetary standard.** Every name here is provisional so that the
connection standards (T830, with T828 for authority) can adopt, map or replace each one; section 14 is the crosswalk. Task T784.
Owner: platform. Inputs read: Cosmogenitor's provider settings (T209), the T208 provider contract, Sonalon's provider interface
(`fabric/PROVIDER.md`), PLC's provider plan, and T783 (pinned at platform `e5cd7b3`, `contracts/resource-profiles/0.1.0-draft.6/`).

**Draft.4 is draft.3 with wording only** (cyberplanetary's last note: the remaining bare "provider" in prose is qualified); no code, test or fixture changed. **Draft.3 changed draft.2 in these ways** (re-reviews by Cosmogenitor and cyberplanetary of platform `94ddcde`): a retired connection id can be revived as a new live revision after its tombstone, as in Cosmogenitor's store (section 6); a `scope-changed` decision that no single grant covers although the grants together name every operation and category says so with `combination: true` (section 7); one deep state check for every public function, so they agree on a corrupt state (section 6); the limit that a hostname's spelling is checked and not where it resolves (section 5); Cosmogenitor's 58 endpoint vectors are a test (section 14). **Draft.2 changed draft.1 in these ways** (reviews by Cosmogenitor, cyberplanetary, Sonalon, PLC and devops of platform `1adcf59`): an optional `capability` facet on slots (section 3); `http` allowed to a machine or network the caller is on, with the scheme part of the destination (section 5); the credential-shaped query rule is the union of two lists (section 5); every network route names its own endpoint (section 4); `routeAvailable` must be a boolean (section 7); `decideCandidates` shares `decide`'s reading and judgement (section 8); `importRegistry` is a single command (section 10); readers never throw on a corrupt state and mutations check the whole state first (section 6); the query stays after the path in `resolveSources` (section 8); `compactReceipts` (section 12); the wording of names, standing refusals, Sonalon's categories, PLC's folding and resume across candidates. Draft.1 stays as the reviewed archive.

`registry.mjs` is the normative text (a pure state machine). `schema.json` is shape only. `check.mjs`, `concurrency.mjs`, `existing.mjs`
and `diff.mjs` are the checks. This file is the specification a second implementer works from.

## 1. What this is and is not

A **portable connection registry** records what a person or an operator has chosen to reach, for each of eight **connection roles**,
and answers one question about a call: may it go to the selected destination now? It is a pure state machine: no network, no clock, no
storage, no randomness. The host injects configuration and a store; the registry computes the next state. It is not an account
service, a router, a transport (T787), an authority profile (T789) or an invitation flow (T792); it holds no credential and no price.

Local-only is complete operation: with nothing selected every call is answered `local`.

## 2. Names (provisional; qualified, as Cyberplanetary asked)

| Word used here | Meaning here | Not to be confused with |
| --- | --- | --- |
| portable connection, **connection record** | a versioned record binding one connection role to one connection provider endpoint | CP "connection capability profile"; "world connection" and "spatial connection" |
| **connection role** | one of eight roles below | CP 0000 "role" (a set of provisions); the core "contextual role" |
| **connection provider** (`provider` in fields; prose always says 'connection provider') | a descriptor of a service offering one or more connection roles at named endpoints | CP 0005 "provider" (qualified producer of records); T208's model provider |
| **route** | an explicit way a call reaches the destination | a route in a world |
| **standing grant** (`grant`, effect `allow`) and **standing refusal** (effect `deny`) | a person's or operator's standing permission, or standing refusal, for one connection role at one destination for a scope | `allow` maps to the core "permission by explicit grant"; it is not the core "capability as granted authority". **A standing refusal has no counterpart there: it is a new sense, named as such.** |
| **selected** | the one connection chosen per role (`selected` in the state) | "selection" as a document |
| **authority reference** (`authorityRef`) | a string pointing at an authority defined elsewhere (T789's form) | "authority" itself: the pointer is not an authority. The word is used in this contract only for that pointer; where this text says a distributor decides nothing about identity it says "no say" |
| **capability id** (`profile` in fields) | the opaque id and version a connection record declares (T783's `provisional/cap/...` ids) | the reserved Cyberplanetary "connection capability profile". The field is called `profile` because T783's `requires[].profile` is; a rename belongs to the T830 mapping |

## 3. Connection roles

`identity-contact`, `compute`, `data-feed`, `catalog`, `blob-store`, `distributor`, `rendezvous`, `relay`. One connection provider can offer several connection roles; each is bound and selected separately, so changing one connection role's selection changes no other.

A **slot** is where one selected connection lives: the connection role alone (`compute`), or the connection role with a **capability facet** (`compute:speech`). A host that keeps separate defaults per capability under one connection role (Cosmogenitor's text and speech defaults are both the compute role) uses one slot per capability, each with its own selected connection and its own revision counter. The facet is a short lowercase word chosen by the application; a connection record carries it as `capability` (or none), and a connection fills only the slot with its own role and facet. A grant stays per role and destination, whatever the facet.

## 4. Documents

**Provider** `{id, label, visibility, roles[], endpoints[{id, url}]}`. `id` is `service:` plus a lowercase name (a T783 logical id); a
`url` is an endpoint under section 5; `visibility` is `private` or `public`. Closed fields; 1 to 16 endpoints with unique ids; roles distinct.

**Connection record** `{id, revision, role, provider, endpointId, profile{profile, version}, authorityRef, format?, capability?, routes[], selectedRoute, secretRef, mirrors?, label, visibility}`. `id` is `conn:` plus a lowercase name. `profile` is the declared capability id and version (T783's opaque ids). `format` (optional) is a short lowercase word naming the dialect the host's adapter speaks to this destination (for example a request format); the
registry does not interpret it. It is part of the record, so a change is a new revision and cannot silently alter an already selected revision. `authorityRef` is `null` or a reference string; its form is T789's. `secretRef` is `null` or `secret:` plus a name: **a name
the host resolves, never a secret** (section 11). `routes` is 1 to 8 route choices `{kind, endpointId?}` where `kind` is `local`,
`lan`, `direct`, `rendezvous`, `relay` or `file`; `local` and `file` have no network destination and take no `endpointId`; **every other kind names the endpoint it uses** (`endpointId` is required), so a relay or rendezvous route never borrows the destination, and so the grants, of another route. `selectedRoute`
is an **explicit integer index** into `routes`: there is no default and no fallback. `mirrors` (distributor only) is section 8. The role,
the connection provider's offered roles, every named endpoint id and the connection provider's existence are checked when the record is saved.

**Standing grant** `{id, role, destination, scope{operations[], categories[]}, effect, createdAtRevision}`. `destination` is a canonical
endpoint identity. `operations` and `categories` are 1 to 32 short lowercase words each (`[a-z][a-z0-9-]{0,47}`), stored sorted and
unique. `effect` is `allow` or `deny`. **Categories are short lowercase words chosen by the application**: the registry compares them exactly and defines no closed vocabulary. They are not free text: Sonalon's `contextCategoriesSent` are free strings of any form (today `the complete assembled prompt`), so Sonalon maps its strings to registry words when it adopts the registry, and likewise its `externalDestination.host` to a canonical endpoint identity. A grant **covers** a call when the call's
operation is in `operations` and every one of the call's categories is in `categories`.

**Call** `{role, operation, categories[], capability?, routeAvailable?}`: a known connection role, one operation word, 1 or more category words, an optional capability word that names the slot, and an optional `routeAvailable` that **must be a boolean when present**.

**State** `{format, revision, providers, connections, selected, grants[], receipts}` (`providers` holds the connection providers). `providers[id] = {revision, value}`;
`connections[id] = {head, versions{n: record}}` (each saved edit is a new immutable version `n`; a retired head carries `retired: true`);
`selected[slot] = {revision, connection: [id, revision] | null}` (the slot is the connection role, or `role:capability`); `grants` is an array in creation order; `receipts[operationId] =
{signature, receipt}`; `revision` counts accepted mutations.

## 5. Endpoint identity

The destination of a call is the **canonical endpoint identity** of the selected route's endpoint: the scheme + `//` + host (lower case, no
trailing dot) + `:port` only if not the default + the path and the query as the WHATWG URL parser serializes them (dot segments resolved). **The query is kept exactly as written, in its order: parameters are never sorted, so `?a=1&b=2` and `?b=2&a=1` are two destinations.** What the URL parser does stays: a backslash in the path becomes a slash, an internationalised host becomes its punycode form, an IPv6 literal keeps its brackets; a percent-encoded path is kept as written, so `v1%2fv2` and `v1/v2` are two destinations. **`https`, or `http` only to a machine or network the caller is on:** loopback (`127.0.0.0/8`, `::1`), a private or link-local address (`10/8`, `172.16/12`, `192.168/16`, `169.254/16`, IPv6 `fc00::/7` and `fe80::/10`), `localhost`, or a `*.localhost`, `*.local` or `*.internal` name. **The scheme is part of the identity**: `http://h/x` and `https://h/x` are two destinations. A user name or a fragment is refused. **The registry checks the spelling of the host, not where it resolves:** a name ending `.local` or `.internal`, or a private-looking name, can resolve anywhere on a network the registry cannot see, so `http` to such a name is allowed by its spelling only. A query name is refused if the segment rule (a name with a segment `sig`, `signature`, `token`, `secret`, `password`, `passwd`, `credential`, `key`, `sas` or `auth`, or `X-Amz-*`, `X-Goog-*`) **or** the exact-name list refuses it; the exact names, compared case-insensitively, are `key`, `api_key`, `api-key`, `apikey`, `access_token`, `access-key`, `refresh_token`, `id_token`, `token`, `jwt`, `password`, `secret`, `client_secret`, `secret_key`, `private_key`, `authorization`, `auth`, `bearer`, `code`, `cookie`, `session`, `sessionid`, `session_id`, `signature`, `sig` (Cosmogenitor's controller list, plus the OAuth `code`, `apikey` and session names). The union means an endpoint the registry accepts is one Cosmogenitor's controller accepts; the other way round it can refuse a name theirs accepts (for example `primary_key`), and an adapter then reports that endpoint. Benign routing queries (`tenant`, `api-version`) stay part of the identity. A different
host, port, path or query is a different destination. This is Cosmogenitor's credential-binding identity (T209). The identity is that of the **endpoint as saved**, a base: the registry folds no API suffix and strips no trailing slash. The host computes the destination identity, folding as it chooses, before it gives the registry an endpoint: PLC folds one trailing `/chat/completions` and trailing slashes each time it computes its token key and does not rewrite the saved endpoint; Cosmogenitor appends to a base. A host that folds stores the folded base as the connection provider's endpoint, so that one endpoint a person typed with or without the suffix is one destination.

## 6. Commands, revisions, idempotency (Cosmogenitor's pattern, generalised)

`apply(state, command, operationId)` is pure and returns the next state and a receipt, or errors. Commands: `saveProvider`, `saveConnection`, `retireConnection`, `select`, `grant`, `revoke` and `import`.

- **Revisions.** `saveProvider` and `saveConnection` carry `expectedRevision` (0 for new); a stale value is `revision-conflict` and nothing
  is overwritten. A connection edit is a new immutable revision; a caller cannot supply the revision. A connection keeps its connection role. A retired head is a tombstone and **retirement consumes a revision** (the tombstone is the next revision; Cosmogenitor's store does the same, and an adapter that mirrors its history reproduces its numbers); older revisions stay available; **a retired id can be revived**: saving it with `expectedRevision` equal to the tombstone's revision makes the next revision a live record, as Cosmogenitor's store does (retire at revision 2, save again at 2 gives revision 3); the tombstone itself stays unselectable and older revisions stay as they were. A selected connection cannot be retired.
- **Selecting** names the connection role, an optional `capability`, and `[id, revision]` (never the latest head), and carries `expectedRevision` of that slot's selection; the connection's role and capability facet must match the slot. `null` clears it.
  The role must match; a retired revision cannot be selected.
- **Idempotency.** Every command carries an `operationId` (8 to 128 characters of `[A-Za-z0-9._:-]`). An exact replay returns the original
  receipt and changes nothing; the same id with another command is `operation-id-reused`.
- **Atomic.** A command either applies completely or not at all; it never mutates its input.
- **Untrusted state.** A state read from a host store is checked before use, **by one rule for every public function**: the whole state is checked (`validateStateDeep`: every connection provider, every connection revision including that a network route names its endpoint, every selected slot, every grant and every receipt), and a state that fails is refused (`decide` answers `invalid`, `diagnose` reports `bad-state`, the others return `{ok: false}`), whichever role or record a call concerns. The answer is remembered per state object, because a state is an immutable value (`apply` returns a new one). A state that passes may still point at a missing connection provider or endpoint (the stores of two programs can disagree): `decide` then answers `unavailable`. **No public function throws on a malformed state.**
- **Limits.** 256 connection providers, 512 connections, 2048 grants, 10000 receipts, 16 endpoints per connection provider, 8 routes, 8 mirrors, 32 operations and 32 categories per scope; a command past a limit is refused. A full receipt table still replays an old operation.

## 7. decide: the one question

`decide(state, call)` is pure and returns one of `local`, `allow`, `deny`, `unavailable`, `decisionRequired` (or `invalid`). In this order:

1. A malformed call is `invalid`: unknown role, an operation or category that is not a short lowercase word, no categories, a `capability` that is not a short lowercase word, or a `routeAvailable` that is present and not a boolean (a string, a number or null is invalid, never "available").
2. No connection selected for the call's slot (the connection role, or the connection role with the call's `capability`): `local` (via `no-connection`).
3. The selected connection's route at `selectedRoute`. If the connection provider is missing, or the endpoint **the route names** is missing (a network route with no `endpointId` has none), or the endpoint is not a valid identity: `unavailable` with the reason `provider-missing`, `endpoint-missing`
   or `endpoint-invalid`.
4. A `local` or `file` route has no destination: `local`. Nothing leaves over a network.
5. `routeAvailable === false`: `unavailable`. **No other route is tried and a `local` route behind it is never substituted.**
6. Among grants for this connection role **and this destination**: a covering `deny` gives `deny`; else a covering `allow` gives `allow` (a deny wins
   over an allow).
7. Otherwise `decisionRequired`, with a `change`, an object whose member `kind` is `first-use`, `scope-changed` or `destination-changed` and which carries the further members named here: if there are allow grants for the connection role at this destination (none covering) the change is
   `scope-changed` with `addedOperations` (the call's operation if no such grant has it) and `addedCategories` (the call's categories none of those grants has); **both are arrays that are sorted and have no duplicates, whatever the call repeated**, **and a member `combination: true` present only when both arrays are empty** (two grants at this destination together name every operation and category of the call while no single grant covers it: the registry never combines grants, since that would allow an operation on categories neither grant allows, so it asks, and says that it is the combination that no grant covers); else if there are allow grants for the connection role at other destinations it is `destination-changed` with
   `previousDestinations` (sorted, unique); else `first-use`.
8. `proposed` is `{role, destination, scope: {operations: [operation], categories: sorted unique categories}}` and
   `decisionId = "decision:" + first 32 lower-case hex characters of SHA-256(UTF-8 of canonical JSON of proposed)`, where canonical JSON has
   object keys sorted, no whitespace, arrays in order. The same call always gives the same `decisionId`, so a host asks once; a different
   operation, category set or destination is a different decision.

**Result members.** The result always has `decision`. Beyond that: `invalid` has nothing else. `local` for no selected connection has `role`, `via: "no-connection"` and `destination: null`. Every outcome has `capability` too when the call had one. Every other outcome has `role`, `connection` (`[id, revision]` of the selected connection) and `via` (the selected route's `kind`). `local` for a
`local` or `file` route and `unavailable` for a missing connection provider or endpoint have `destination: null`. `unavailable` for `routeAvailable === false`, `allow`, `deny` and
`decisionRequired` have `destination` (the identity). `allow` and `deny` have `grant` (the id of the covering grant: the first matching one in creation order).
`decisionRequired` has `decisionId`, `change` and `proposed`. Every outcome except `invalid` also has `reasons`: explanatory text, **not part of the contract** and not compared.

The registry never creates a grant: accepting a decision is the host issuing a `grant` command with `proposed`. A call to the same
destination under a new connection revision, or a new connection to the same destination, needs no new decision.

## 8. Mirrors and candidates

A **distributor** connection may carry `mirrors`: an ordered list of `{provider, endpointId}` (up to 8), each naming a connection provider that offers
the distributor role and an endpoint it has, none repeated and none the primary. The candidates for a source are the primary endpoint then
the mirrors in order. `resolveSources(state, descriptor)` joins each candidate's destination with a T783 descriptor artifact's `name` by path segments added to the endpoint's **path, with the endpoint's query kept after it** (`https://h/files?tenant=a` and `x.json` give `https://h/files/x.json?tenant=a`) and returns, per artifact, `role`, `name`, `sha256`, `bytes`, `url` (the first
candidate) and `candidates[{url, destination, via, provider, endpointId}]`. `decideCandidates(state, call)` reads the call and judges each candidate **exactly as `decide` does** (the same validation, the same members including `change`, `proposed` and `decisionId`, the same refusal of an invalid call), so each mirror needs its own grant. For a `local` or `file` distributor route it answers `local` with one candidate, as `decide` does; for a missing endpoint, `unavailable`. `decideCandidates` ignores `routeAvailable`: whether a candidate can be reached is the consumer's own observation and does not change the decision for another candidate.

**A distributor endpoint is a locator and has no say over identity.** Identity (id, revision, digest, size) comes only from the
descriptor and is the same whichever candidate serves it. Every candidate must yield exactly the bytes the descriptor pins; trying the next
candidate after a failure, or after a size or digest mismatch, is therefore not a behavioural fallback. A mismatch is a typed error for the consumer to report (never a silent skip), and the list is explicit and shown to the person (`diagnose`). **Resume is the consumer's (T794's), and nothing here promises it:** a transfer that continues from another candidate keeps bytes it already holds only if per-chunk digests verify them, otherwise it restarts that artifact from the new candidate, so one bad mirror cannot taint an artifact. A file or a peer stream can be a candidate beyond HTTP (its own `via`); that is T794's and does not change the shape.

## 9. Diagnostics

`diagnose(state)` returns deterministic user-readable lines: one per role (local-only, connected with its destination, route kind, number of
standing grants and any mirrors in order, or unusable and why), then one per grant. It never prints a secret reference or a query string
that carries a credential (such queries are refused at entry).

## 10. Export and import: configuration only

`exportRegistry` carries connection providers, connection heads (no revision) and the chosen connection per role. Private connection providers and connections
are left out unless asked. It carries **no grant and no decision: consent is not portable.** `importRegistry` is **one command** (`{op: 'import', document}`), so it is atomic against a store: all of it applies, or none, with one receipt listing the ids added. It adds providers and connections as first revisions and **never changes a selection or a grant**. An entry whose id is already present with identical content is
skipped (importing twice is harmless); with different content it is refused as `import-collision` naming the id, so an import can never
silently replace a connection provider's endpoint or a connection. A person edits an existing record explicitly. Either direction refuses a
credential-shaped key at any depth.

## 11. Secrets

A record holds `secretRef` only. The host resolves a name to a secret **keyed by the destination's canonical endpoint identity**; a secret
is never copied to another destination, never placed in a record, event, receipt, error or diagnostic, never in the registry's export, and a redirect is not
followed (Cosmogenitor's rule; PLC's code does not specify redirects). How the host stores it (tab memory as in T209, a keychain, an operator secret store, memory only with nothing persisted as PLC does when its vault is on and 'remember' is off) is the host's; the same rules hold for each. A host that offers an export of its own settings with a person-chosen password-encrypted key (as PLC does when the person ticks it) does so outside the registry: the registry's own export never carries a secret, encrypted or not.
The registry refuses keys named `token`, `accessToken`, `refreshToken`, `secret`, `password`, `passwd`, `authorization`, `apiKey`,
`credential(s)`, `bearer`, `cookie`, `privateKey` or `sessionKey` anywhere in a document (`secretRef` is allowed). This is a boundary, not a
detector of secrets hidden in free text.

## 12. Stores and concurrency

A store is `{read() -> {version, state}, commit({expectedVersion, state})}` and must publish the whole state atomically, throwing
`store-conflict` if another writer got there first. `mutate(store, command, operationId, {attempts, backoff})` re-reads and re-applies on a conflict (up to `attempts`, 64 by default, then an explicit `store_busy`; `backoff` is an optional host-injected async function awaited after a conflict, because the registry has no clock or randomness): changes to
different objects both land; a change to the same object is refused by its `expectedRevision`, never overwritten; a replayed operation is
never committed twice. The receipt table (10000) stops new commands loudly (`receipts_full`) because silently forgetting an operation id would let a replay apply twice; `compactReceipts(state, {keep})` drops the oldest receipts for a host that knows no dropped operation will ever be replayed. `createMemoryStore` (in-process) and `createDirStore` (`file-store.mjs`: each version is a complete file published by an
atomic `link()`, so a killed writer leaves nothing half-published and there is no lock to go stale; the directory entry is synced after the link, but the tests kill writers with SIGKILL and do not simulate power loss) are references. `concurrency.mjs` runs six
processes in parallel and five rounds of SIGKILL against the directory store.

## 13. Neutral by construction

The registry has no default hostname or account id. The neutral configuration (`fixtures/neutral-local-only.json`) is local-only. The first-party,
self-run and private-cluster configurations are examples using example hostnames; `check.mjs` scans the registry source and the neutral and
example files for the first-party hostnames and fails if one appears. (The scan is for hostnames; format ids carry the programme's name.)

## 14. Crosswalk (partial correspondence stated, not hidden)

| Existing | Meaning there | Correspondence |
| --- | --- | --- |
| T209 settings (`PROVIDER-SETTINGS.md`) | per-capability selection `{revision, value}`, `expectedRevision`, `operationId`, `settings-conflict`; named connections `named-connection:[id, revision]` with tombstones; tab-memory credentials keyed by canonical endpoint identity | Generalised, not wrapped or migrated: Cosmogenitor leaves its records alone and would adopt through an adapter on its own task. Their per-capability defaults (text and speech, both the compute role) are slots with a capability facet (section 3). **Model identity (id and revision), location class, constraints and the person's name stay in their store and their T208 declaration, outside the registry**; the adapter creates connection records from their named connections and keeps the mapping. Their capability defaults store a copy of the settings value, not a reference, so an adapter maps by value. Their query rule is an exact-name list and the registry's is the union with the segment rule (section 5); their `endpointIdentity` accepts `http` to local addresses and so does the registry; their retirement writes a tombstone as the next revision, and their store lets a retired name be saved again (as the registry now does). **Vectors:** `vectors/cosmogenitor-endpoint-identity-vectors.json` (58 cases from their real `endpointIdentity` at 8590fa80; 40 query names and 18 URLs) is compared by `check.mjs`: nothing the registry accepts is refused by their controller, every identity both accept is equal, and the registry is stricter in exactly twelve documented cases (the query names `code`, `session`, `sessionid`, `sas`, `credential`, `passwd`, `key_id`, `primary_key`, `sas_url`, `auth_mode`, `bearer`, and `http` to a public host). An adapter reports those connections readably; it does not drop them. Revision, idempotency, tombstone and endpoint-identity rules are the same; the registry adds roles, routes, authority reference, grants and mirrors. Partial. |
| PLC (`chat/provider/endpoint-tokens.mjs`, `provider-settings.mjs`) | token key = origin + path + query, hash dropped, trailing slashes removed, ONE trailing `/chat/completions` removed; the key in two places (per destination and for the endpoint in use) and memory-only when the vault is on and 'remember' is off; a settings export may carry it password-encrypted when ticked; format (chat completions, responses, messages) stored beside the endpoint | Same destination-bound rule, with PLC's suffix and slash folding done by the host when it computes the identity, before it gives the registry an endpoint; with PLC's vault off its tokens live in session storage and disappear with the tab. A `secretRef` may resolve to memory. The registry's own export carries no secret. The format becomes a field of the connection record. Redirects: unspecified in PLC. Partial. |
| T208 provider location classes | `device`, `lan`, `own-endpoint`, `external`, `platform`, `peer` are **provider classes** | Not route kinds. Route kinds here are `local`, `lan`, `direct`, `rendezvous`, `relay`, `file`; a mapping between the two is explicit and not implied. Partial. |
| Sonalon `externalDestination {host, contextCategoriesSent[]}` | where prompts go and the categories sent, shown before enabling | The idea and both fields become a grant's destination and categories. **Sonalon's categories are free strings of any form, not words, and its `externalDestination.host` is a host string, not a canonical endpoint identity: a mapping is needed on Sonalon's side when it adopts the registry (to words, and to an identity).** Sonalon's rules (never retry inside the provider, never fall back, credentials never in a record) are rules of providers of generation; for hash-pinned files an ordered mirror list is a different case (section 8). Partial. |
| T783 resource profiles (draft.6) | logical id, revision, digest, location kept apart; artifact `name` | Reused: connection providers are `service:` ids; `resolveSources` joins a distributor endpoint with the artifact `name` and changes nothing else. No field is redefined. |
| T789 authority profile | issuer, holder, resource, action, scope, invitations | `authorityRef` is only a pointer whose form T789 defines. Not an authority. |
| T787 transport adapters | named endpoint and channel bindings | T787 implements channels; this contract names route kinds and endpoints. |
| T794 distributor | `<endpoint>/<name>` plain static files, by name, no redirects, Range on a stable URL | Matches `resolveSources`; the distributor has no authority over identity. |
| Cyberplanetary T830 and T828 | connection capability profile, capability offer, authority | Not used and not depended on. Names to avoid are listed in section 2; the mapping is a later successor task. |

## 15. Not in T784

No server, account service, router or transport adapter. No authority profile (T789) and **no invitation flow (T792): the invitation path is
proved under T792, which depends on T787 and so on T784; waiting for it here would deadlock.** T784 proves the configuration path and an
invitation-shaped import that adds a connection and a connection provider and grants nothing. No vault implementation beyond the host's. No change to
any existing app's settings store. No closed vocabulary of grant categories, and no model identity or constraints (T208 declarations stay in the app's store). No money or credit meaning. The extracted shared library is a
successor task.

## 16. Versions and what no check proves

Until T784 is accepted, drafts are versioned folders (`0.1.0-draft.N`) kept as reviewed archives. The checks prove the rules above on
synthetic fixtures and the owners' tests; they do not prove a real browser store, real network behaviour, a real secret store or a real
person's decisions.
