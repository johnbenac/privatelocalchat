# PLC hosted person client 1.0.0 (T2593)

The browser imports a fetch-only client. The driver runs the pinned T2614
multi-host profile on one Linux machine. Two synthetic humans share one
Chromium page. HTTP stays on loopback. The page server forwards consumer
requests without Origin. The installation keeps its original configuration.

Use Node 22.24.0, Playwright 1.59.1 and its Chromium headless shell
147.0.7727.15 (build 1217). Use a fresh output path and a private disk
directory for scratch. GNU tar and the repository dependencies are required.

```sh
node --test tests/o230-client.test.mjs
node tools/o230/hosted-leg.mjs --out /absolute/new-run --scratch /absolute/private
```

Scratch defaults to the OS temporary directory. Use disk on this host.
The default archive is `/var/lib/cosmoshot/infra-ready-20261215/t2600-final/final.tar.gz`.
Use `--archive PATH` for another copy of the same forge package
`sonalon/sonalon-person-service` at the Sonalon revision below.
The driver checks SHA-256
`da08665120e8db9f2620bd55a807d990a27d8f37b7640ad54ed90537fb9bdee8`
before extraction. These are its SOURCE-PINS.

```
Artifact: sonalon-person-service/0.1.0-draft.1
API: O230 person service 1.0.0
Sonalon: 5680a8177e9127dbc4859cb93fe46a01334cdbf9
T2604: cf63140b0969485aa87b48f025af431266a1537e
T2608: 6e1e8f55f4d4472522234f93a62813ee977d6334, with the packaged restore module at 85a2816f
T2609: 25e7defcdcf5b13ecffc84afe9e4ed02d9f65f34 with scheduler pin 026f57982a974e25fde4fcf8e11dc1b782799915
T2594: 861f2387c95ce2dae5c776e1ac7163a96c34f4c7
T2595: 2195cf00798f1748af28fb95a2760cab7e7b1e94
T2596: e017b7406dddb94ee6e099814799fb859f697593
T2597: 7425062a5b09f10d774f820e387b692fd6570053
T2598: f114b526aaf93279fe5a821476cc105a5217edad
T2599: d2ac73d9b12779358ab409d7dbfa74cbfa06dc0a
```

Each run installs fresh state. The driver closes the browser and both
listeners and removes its temporary directory on exit, including errors.
Keep run.json for times, host, browser, source hashes and producer pins.
Check receipts.json for eight rows with pass true. Each row gives limits
and observed fields. Concurrent delivery order may vary. Compare by occurrence.

| Scenario | Check | Fields under observed | Boundary |
| --- | --- | --- | --- |
| design | Rowan and the three manifest payload hashes | hashes, verdict, discovery | The packaged receiver checks the draft. No lifecycle simulation. |
| dedicated | Separate people and exact histories | histories | The installation creates them. |
| shared | Both humans speak in group and private encounters together | histories, sent | Conflicting words are synthetic. Each replay must match exactly. |
| attribution | Same name, distinct owners and speakers | residents, speakers | Names come from installation records. Wire attribution uses IDs. |
| replacement | New client and grant, same owner, cursor suffix, outstanding operation recovered once | before, after, freshGrant, suffix, pending, recovered, copies, histories | Client IDs are local. The participant session is reused. Pending means a contribution awaiting acknowledgement. |
| wrong-person | Wrong intended person | status, code | Admission only. |
| reserved | Emma rejected at all four paths | verdict, values | Browser draft receiver outside the service wire. |
| revoked | Replay fails after operator action | revoked, status, code | Operator calls T2597 revoke on the grant. No wire revoke route. |

The shared scenario also races four writes and one read for 20 rounds.
Each private stream must retain one copy per pair of identical writes.
Receipts must agree. A concurrent read must see a complete prefix.
Changed content under the same ID must fail with conflicting_occurrence.
The final private counts in concurrency must both equal 21.

The proxy discards one successful response. The new client retries the same
operation and compares the result with that response. The journal stays
with the service. No live model, tool outcome route, production TLS,
replication, browser-local recovery, T2615 bodies or phone proof is claimed.
Wire 1.0.0 exposes no inference job status or tool receipts.

## Browser-local leg

PLC drives the visible controls in Sonalon's unmodified T2607 desk and notes
shells. A dedicated person uses IndexedDB for history and OPFS for weights.
Speech means the person committed an utterance after local CPU/WASM inference
through **Offer a turn**. There is no text-to-speech audio.

Use Node 22.24.0, Playwright 1.59.1 and headless desktop Chromium 147.0.7727.15.
Use GNU tar, a fresh output path and private disk scratch with at least 2 GB
free. Allow at least 3 GB of available memory.

```sh
nice node tools/o230/local-leg.mjs --out /absolute/new-run --scratch /absolute/private --kit /absolute/kit.tar.gz --archive /absolute/final.tar.gz --weights /absolute/weights
```

Only `--out` is required on the qualification host. `--scratch` defaults to the folder that holds
`--out` (it needs room for the 1.2 GB of weights the browser copies into its profile). The driver checks both
archives before extraction. It removes its temporary directory and browser
profile on exit. Keep `receipts.json` and `witness.md`. A successful run
requires all checks below. Use fresh profiles for repeats.

- Kit `sonalon/sonalon-t2607-browser-local` at `27541f33747a0048ef7fbbd244c72b4e54debd4d`
  (AGPL-3.0-only), SHA-256 `65bb6985cf4b14d22a91edfeb32dbe561e3d9c912cd1525c8e01e2fe3659b1fe`.
- O230 archive as above, SHA-256 `da08665120e8db9f2620bd55a807d990a27d8f37b7640ad54ed90537fb9bdee8`.
- Qwen3.5-2B Q4_0, wllama v1q. Supply all 13 local files named in the
  kit's `model-files.tsv`. The driver checks each digest before serving.

| Acceptance item | Scenario | Receipt fields | Limit |
| --- | --- | --- | --- |
| Design comparison | Hash all three payloads and run the packaged draft receiver. Check Rowan and two dedicated expectations. | design.hashes, design.verdict | Local IDs are generated. Hosted lifecycle events are separate. |
| Rowan mapping | Use the kit README verbatim for the premise, temperament, voice and visitor sentence. Check both stored copies. | design.fileSha256, design.instructionSha256, people | PLC adds no words. |
| Two individuals | Create and start twice. Compare identity pairs and holdings. | people | One issuer per profile. |
| Scoped history | Switch people on the desk and in notes. Compare every displayed line with the selected records. | views, people.records | Synthetic private conversations only. |
| Suspend and start | Offer a turn during suspension. Check person_inactive and a new generation with unchanged history. | transitions, refusals | Explicit controls only. |
| Unapproved copy | Try the copy button and check copy_authority_required. | refusals | No transfer. |
| Network cut | Stop the loopback server and set Chromium offline. Block other origins throughout. | cut, requests | Browser controls. No reconnect or external coordinator. |
| Offline speech | Record new words after restart and require a committed reply. | attempts, people.records | Up to three offers per exchange, fifteen minutes each. Words may vary. |
| Full restart | Close Chromium. Reopen the saved desk URL offline in the same profile and start again. | views, transitions, requests | Requires retained browser data. |
| Reload recovery | Reload offline and compare the full journal and display. | views, people.records | No eviction or crash test. |
| Storage and journal | Measure quota, persistence and OPFS before and after install. Count encoded designs and records. | storage, people.usedBytes, timings | Shared 1 MiB journal budget. Install timeout 20 minutes. |
| Device | Read CPU, logical cores, RAM, OS, kernel and browser versions. | device, pins | Desktop headless only. |
| Phone gap | Keep the real phone repeat separate. | limits.phone | Infra T2606 covers feasibility. PLC T2616 owns the repeat. No mobile claim. |

Evidence of 16 Dec 2026: `/cosmoshot/store/privatelocalchat/qualification/t2593-local-20261216/` (two
passing runs, their comparison in `COMPARISON.md`, `SHA256SUMS`). Both runs measured
`navigator.storage.persisted()` as false: the browser may evict the profile's data under storage
pressure, and with it both people. The model's replies were identical across the runs because
generation is deterministic here; the driver requires only a committed, non-empty reply.

## Combined witness leg

PLC reproduces Sonalon's T2615 receipts, then runs a new encounter through
the unmodified loopback HTTP adapter. Use Node 22.24.0, GNU tar, Playwright
1.59.1 and its headless Chromium 147.0.7727.15. Download the archive first.

```sh
node tools/o230/combined-leg.mjs --out /absolute/new-run --sonalon /absolute/sonalon-3291ed1f.tar.gz --platform /absolute/platform --scratch /absolute/private
```

Only `--out` is required on the qualification host. Scratch defaults to its
parent. The driver removes its own temporary tree and fresh browser profile.
Keep `receipts.json` and `witness.md`. Each scenario must have `pass: true`.

- Sonalon release `3291ed1fd8ba8a3531d8b76dec62620d30d2dc88` (AGPL-3.0-only),
  [source archive](https://cdn.aiofourown.com/sonalon/source/sonalon-ee8b2174ae7a-3291ed1fd8ba8a3531d8b76dec62620d30d2dc88.tar.gz),
  SHA-256 `503aad9bfd4c40e5b37be3faf7b811d6cf4c8a88591c94921fca23f9697cee27`.
  Default file `/var/lib/cosmoshot/plc-t2593c/input/sonalon-3291ed1f.tar.gz`.
- Platform `d2ac73d9b12779358ab409d7dbfa74cbfa06dc0a`,
  `foundation/o230-effects/store.mjs` under the supplied directory, SHA-256
  `48d06e2e593bdeff4583150338c79cea2aefb78cf35335df4c5100cb2a42cbb8`.
  By default git reads that revision from `/cosmoshot/platform`.
- Published receipts SHA-256 `167488c6007d52436dadbb610bf287557f8b40c40114a007207ac36e89382bec`.
  Canonical SHA-256 `ca8842ab40e79b4f766996088279bdeebaadf181de1142ff9b87efe8897752cc`.

| Acceptance item | Scenario | Receipt fields | Limit |
| --- | --- | --- | --- |
| Published receipts | Run Sonalon's replay command and check all 20 results and both hashes. | reproduction | Separate process and world. |
| Two humans | Compare principals, bodies, presences and controllers for both Alex labels. | scenarios.identity | Labels come from the pinned config. |
| Overlap | Send two poses and two motions together. Tick each body of the same person in a different place. | scenarios.overlap | One logical instant. The adapter serializes requests. |
| Shared act | Try the first human's cupboard offer as the other human, then as its owner. | scenarios.act | Scripted act only. |
| Private episodes | Check each offers list and workshop activity. | scenarios.act, scenarios.receiving.views | Workshop belongs to the person alone. |
| Reconnect | Replace the first human and garden controllers. Check higher epochs, stable handles, world IDs and stale refusals. | scenarios.reconnect, ledger.epochs | The spatial permit command gives party and body IDs. Only the producer replay checks world count. |
| Human revocation | Retire the second human. Probe readmission and all survivors. | scenarios.humanRevocation | Keeper action. |
| Body revocation | Revoke garden. Check the first human and workshop still act. | scenarios.bodyRevocation | Separate body leases. |
| Local stop | Try workshop motion and an effect after stop. | scenarios.stop | Process lifetime only. |
| Exclusive effect | Try too early and as stale holder. Commit once, retry and conflict at version zero. | scenarios.effects | Compare original sink responses. Every successful replay also emits an effect episode. Only the producer replay inspects the sink directly. |
| Attribution and scope | Compare every PLC view with the source episodes by ID and principal. | scenarios.receiving, ledger.episodes | One trusted page sees the entire fixture ledger. No wire filtering. |
| Limits | Record provider, transport and scope. | provider, limits | No phone, inference, real admission or restart claim. |

T2615 emits controller handles and audience strings. PLC expects participants
and audience lists. The driver joins admissions to participants by handle,
including past controllers. It uses the unchanged `chat/encounters/records.mjs`
in Chromium. It records each episode as external JSON in a scratch ledger
with its original occurrence ID. Shared maps to the encounter, private human
offers to that principal, and bare private to the shared person. PLC's
`audienceWithin` selects each historical view. The check covers ledger rules
only. It does not exercise the chat UI, live access after revocation or storage.
The person has two simulated bodies and a bound presence in the encounter.
The resident avatar is idle. The scripted provider uses no model or speech.
Hosted invitations belong to the hosted leg. Phone proof remains T2616.

## Phone legs (T2616)

Two drivers repeat the work above on the reserved iPhone 15 Pro (Safari). Infra's
lane (T2617) steers the phone through `session.sh`: one owned Safari automation
session, allowed only on two public HTTPS names, and a whole-device cut on
boiler's test AP. Caddy passes each name to a loopback port on this host, where
the driver serves:

| Name | Port | Served by |
| --- | --- | --- |
| `plc-t2616-local.benac.dev` | 26161 | `phone-local-leg.mjs`: a logging pass-through to the T2607 kit's own server |
| `plc-t2616-hosted.benac.dev` | 26162 | `phone-hosted-leg.mjs`: `phone-hosted-server.mjs` with `phone-page.html` |

```sh
node tools/o230/phone-local-leg.mjs --out NEW_DIR [--kit FILE --kit-sha SHA --weights DIR --tier mini|nano]
node tools/o230/phone-hosted-leg.mjs --out NEW_DIR
```

**Browser-local person on the phone.** Install the model, create and start
Rowan, then take one turn: record the visitor's words and offer a turn until a
reply is committed. Then cut the phone off and probe that the origin does not
answer. Next comes a cold page reload from the service worker, which records
the navigation type, transfer size and a new time origin. The journal must read
back exactly as before. A second turn is then taken while still cut off.
Restore, then measure storage. The pass-through records every request per
phase, so the receipt shows whether anything reached the server during the cut.
A cut lasts at most 300 s and cannot be re-armed while on. A longer turn renews
it with a short gap, and the gap is recorded. A receipt is written on failure
too, with the failed phase. A page that reloads by itself during a step is
recorded as a content-process end, which is how iOS ends a page that uses too
much memory.

**Phone-to-desktop replacement.** The phone (person A) and a desktop Chromium
on this host (person B) load the same page. Each fetches its fixture
credentials once from `/handoff/ROLE`. Credentials therefore never pass through
the driver's commands or logs, and a second request for the same role gets 404.
The steps:

1. Both devices join the shared group and their own private encounter.
2. The phone sends one contribution whose acknowledgement the page server
   withholds.
3. The phone is cut off. Its private contribution goes unanswered.
4. The desktop re-admits A with the same session and invitation under a new
   client id. It checks identity and scope, and that B is refused A's cursor.
   It reads the suffix after A's cursor, which holds the outstanding
   contribution. The retry returns the original receipt with a fresh grant,
   stored exactly once. The desktop then carries on in the group.
5. The cut is removed. The phone's private conversation continues.

The receipt records the phone's old group client without judging it. In this
fixture it still answers, because the wire has no rule that retires a client.

`--rehearse` (hosted leg) or `--session` with `rehearsal-session.mjs` (local
leg) runs the same steps with desktop Chromium playing the phone. A rehearsal
is a check of the driver, not evidence.
