# Offline client evidence for T3210

This exercise uses synthetic data in disposable profiles only. The operator tools
stay outside the app build. No public origin, participant credentials, host
handles or production data may enter a browser exercise or its published trace.

## Input checks

From an archive of `tools/o230` at 89587d77f34e47eb1265cd6adaeb3d5b75fe8e8a,
DevOps runs the following command with Node 22.22.2 on the isolated host.

```sh
node tools/o230/t3210.mjs --kit mini-kit.tar.gz --model model.gguf
```

Capture stdout only on success and bind its digest to the frozen T3209 target.
The two files are a reproducible Mini baseline from Sonalon
12601676941c42caeaec5b3c4e338249f35111e1 and the exact Granite weights
named in its model-files.tsv. The archive differs from the T2616 archive.
This validates input bytes only. Record the actual served kit and loaded model
separately before drawing any conclusion about the corrected journey.

## Original records

DevOps verifies the frozen selection, current Platform sessions and visible
initial history through AO. Bind the target digest, exercise, generation,
device, source revision and initial history digest to each capture. Enroll
two distinct clients under the pinned person in `t3210-offline`. Each may
contribute only its own speech and replay only explicitly permitted entries.
Cross-participant visibility requires a current per-entry allowlist.

Pass only the corresponding person, encounter, principal, client and incarnation
to `openOfflineProducer` in `tools/o230/offline-producer.mjs`. Use
`{fresh:true}` once for a controller-confirmed new origin with incarnation
`'1'`. Start at sequence 1. On restart omit that option. Stop on missing
state or uncertain sequence. Never initialize a replacement as the old client.

`append({occurrence,value,parents,frontier})` takes the original operation ID,
synthetic speech and explicit causal state. Use empty parents and frontier only
after observing empty history. Preserve the exact request on retry. A conflict
requires investigation. `replay()` returns the original records in sequence.
Close the handle before discarding the profile.

For each record retain UTF-8 `JSON.stringify(entry)` in original key order
and the unmodified Uint8Array `receiptBytes`. Keep these private. The local
receipt binds the entry digest, identity, sequence and UTC epoch milliseconds.
It attests only to local persistence. DevOps must independently retain the
two SHA-256 digests and enrollment for Workspace's `sourceFor(occurrence)`.
Pass the full envelope with `entry`, `receiptBytes`, `entrySha256` and
`receiptSha256` to Workspace T3211. Record any host receipt separately.
On uncertain dispatch verify first. Never manufacture a new occurrence to
retry one whose outcome is unknown.

## Independent controls

Run the following on the PLC test machine with Playwright Chromium installed.
Choose a new output directory on each invocation.

```sh
PLC_E2E_PROFILE_ROOT=/media/Vivarium/plc node --test tests/o230-offline-producer.browser.mjs
node tools/o230/lifecycle-preflight.mjs --out work/t3210-control
```

The first checks concurrent writers, retries, interrupted transactions,
restart and storage loss. The second suspends only its own browser parent
process and checks an unrelated marker with the loopback server stopped.
Neither establishes phone suspension or host continuity. The integrated run
still needs sealed device observations, verified replay through succession,
stale-controller and fork refusals, explicit gaps and measured outage through
return to the browser. Taskboard receives private replay references and a
nonsecret manifest after correlation against the same deployment.

## Capturing the original bytes

Use `captureOrigin()` from `tools/o230/capture-origin.mjs` on the operator
machine. It serves three read-only assets over loopback. Pin its asset sizes
and hashes. The WebView uses port 23210 through a dedicated USB reverse
forward. Remove that forward and stop the server to cut the app path.
Record the cut separately from any whole-device network outage.

Evaluate `capture` through private browser automation on that origin. Pass
`{enrollment, fresh:true}` once, then wait for service worker control.
On the disconnected page pass `{enrollment, input}`. After a cold restart
pass only `{enrollment}` and compare the entire returned journal. The
automation channel represents bytes as an array. Restore each with
`Uint8Array.from(row.receiptBytes)` before checking the independent digest
and calling Workspace. Seal the bytes before any storage-loss check.
The disposable shell does not run the historical Mini model.

```sh
PLC_E2E_PROFILE_ROOT=/media/Vivarium/plc node --test tests/o230-capture.browser.mjs
```

## Controller transfer

Run the transfer CLI only under the private, controller-owned run directory
after verifying the deployment, generation, session and grant. DevOps
provides the immutable inputs under `in/desktop` and `in/phone`. The CLI
checks record consistency. It cannot authenticate the controller.

```sh
node tools/o230/device-transfer.mjs --root "$RUN" --device desktop --seed --prepare
node tools/o230/device-transfer.mjs --root "$RUN" --device desktop --seed < seed.json
```

The first invocation emits only the enrollment subset, next sequence,
parents and frontier. Keep that output private. The second reads a one-record
array captured from the enrolled browser. It writes the original entry and
receipt, then publishes `out/seed/manifest.json` and prints 1. A partial
output directory blocks retries. Preserve it for reconciliation.

After host acknowledgement, obtain both disconnect observations from
controller replay. Each must contain the same sole desktop seed with
original receipt bytes. Check this across both devices before dispatch.
Use the two commands again for each device without `--seed`, substituting
`desktop` or `phone` and the corresponding new record only. Both offline
entries descend from the same observed seed. The desktop advances to 2
and the fresh phone starts at 1. An additional visible predecessor or
unknown frontier requires a new review of this bounded exercise.

DevOps verifies the raw bytes independently of the manifest before
admission. The outputs under `out/desktop` and `out/phone` are local claims
until the controller separately records retention and verifies replay.

```sh
DEVICE_TRANSFER_ROUNDS=20 node --test tests/o230-device-transfer.test.mjs
```
