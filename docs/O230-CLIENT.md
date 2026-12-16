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
