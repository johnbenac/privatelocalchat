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
