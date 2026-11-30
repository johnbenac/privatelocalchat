<!-- Provenance: copied unchanged from /cosmoshot/store/plc/vault-private-work-20261119/plc-goal-files/t222/identity-storage-agreement.md (sha256 6ff871c0bc1fad8b6cbbea213e4189180115aa73e40c84d2456e9af087fb5e28, 3680 bytes) on 2026-11-30 for T1640, so the agreement is in the repository. The text below the line is the original. -->

# Where this applies

This is the agreement between the two delivery lines of November 2026: the encounter records (`chat/encounters/`, T418) and the rich-character store (`chat/characters/`, T222). It is the reason `individualId` is an opaque string the encounter store accepts unchanged and never infers (point 5), why the two stores have separate keys and locks (points 1 to 3) and why nothing joins them automatically (points 4 and 6). `docs/ENCOUNTERS.md` ("The facade") says how a saved character is linked to a participant: `storedCharacterId`. The text below is a record of what was agreed on 2026-11-16, not a description of the code today; where they differ, the code and `docs/ENCOUNTERS.md` are right.

---

# T418/T222 identity and storage agreement

2026-11-16. Proposed by the delegated T222/T418 coordinators for root review before writer implementation.

1. T418 owns `chat/encounters/`, conversation event/participant attribution and its dedicated `plc.encounters.v1` appLocal store (format 1), coordinated by Web Lock `plc-encounters`.
2. T222 owns `chat/characters/`, rich authored package/asset admission and its dedicated `plc.characters.v1` appLocal store (format 1), coordinated by Web Lock `plc-characters`.
3. There is no shared global individual registry and no cross-task module import required. Neither task writes the other's key or modules. Parent merges shared index/inventory/key-class/docs/precache/baseline edits serially.
4. T222 generates a fresh opaque local individualId for explicit fresh admission and explicit copying of an admitted authored design. `individual:<crypto UUID>` is a local generation convention, not an authenticity standard. An explicit selected-record update preserves its individualId and uses a lock-scoped expected-version conflict check. Source IDs, design IDs/revisions, names, preset IDs and package hashes never select or merge an existing life automatically.
5. T418 accepts an explicit bounded opaque individualId on a participant unchanged; it does not infer that reference from a name/preset/design and does not treat its syntax as proof of identity/authority. Package admission alone never registers a conversation participant, grants runtime authority or continues a Sonalon individual.
6. Existing chatThreads format stays unchanged. Legacy conversation attribution remains explicitly legacy/unknown; no historical individual or authenticated guest is invented. Any additive metadata must preserve older readers and all participating writers.
7. Both stores use appLocal/vault and data-format guards; every new key/file is classified in key-classes and the inventory. Temporary conversation/admission records stay in memory, never persistent storage. Existing data keys/readers remain intact. New format coverage needs actual writer snapshots and newer-data refusal proof.
8. T222 preserves admitted rich transport/resources to its declared supported subset, with exact integrity/definition/semantic validation, required unsupported refusal and named optional omissions. T428 remains rich backup/transfer; T429 context admission; T442 execution; T444/T455/T456 presentation/prepared/media runtime. T222 does not collapse rich storage to a simple preset or claim these later capabilities implemented.
9. Each task tests its actual writers concurrently (4–16 actors, 20 repeats), abrupt lock-holder recovery and stale conflict reporting. No unlocked fallback, silent overwrite, half admission or fabricated continuation. Plain/encrypted reload and temporary behavior need real browser evidence.
10. This agreement creates no board dependency between independently ready T418/T222 and authorizes no publication, deployment or downstream task. Parent review and independently verified handbacks precede origin/dev integration and task closure.

## Review disposition

The T418 coordinator independently read and agreed all ten points without corrections.
Root read all ten points and accepted them with the explicit semantic and evidence conditions:
rich admission retains usable structured package/resources; explicit fresh/update/copy never
continues or selects an individual by incoming claims; actual conflict/vault/format/temp proof
is required. No cross-task import is required; optional pure-helper injection at final integration
creates no new dependency or registry. Root authorized pure and then writer/UI assignments.
