# T33 attended browser witness

Use the authorized Platform operator and first paired invitation handoff for the
Infra READY window. Pass the already agreed hard cutoff in epoch milliseconds:

```sh
node scripts/t33-attended-witness.mjs "$operator_file" "$invitation_file" "$cutoff_ms"
```

The witness checks the selected profile and origins, exact cutoff and invited
participant binding before launching. It uses a disposable isolated Chromium
profile, trusts the selected local CA for that profile, and blocks service workers.
The operator files stay in protected custody.

The shared permit lives at `/var/lib/cosmoshot/t33-witness-state/<cutoff_ms>.json`.
Keep it through the window, across driver exit and replacement. The driver spends the permit before clicking Send, so a terminated driver cannot
race a fallback even when an actual request ID is still unknown. The guarded
outbound route binds the exact browser original before forwarding its work request. A saved ID is evidence of recorded dispatch intent. Confirm transport
and sponsor counts independently with Platform. A failed observer or a lost
response leaves the permit spent and the browser can only check its original.
If the browser itself is lost, hand the saved original to Platform for readback.
Avoid using any unguarded witness runner in the same window.

A verified result requires two same-original observations of the same public
occurrence and exactly one matching rendered reply. Logs carry receipt states
and identifiers or digests. Public-expression absence, scope refusal, startup
failure and a capture failure remain distinct from a verified result.

Run the loopback browser and concurrent permit checks offline:

```sh
node --test tests/t33-witness-permit.test.mjs
node tests/e2e/t33-witness.e2e.mjs
```
