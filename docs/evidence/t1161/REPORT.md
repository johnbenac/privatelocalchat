# T1161 stage 1: same-binary queue policy on the Boiler RTX 3060

Binary: the dev `compat.wasm` 77d16dd0a2ba93b5... (instrumented, compiler-control padded); only the run-time values
`PLC_WEBGPU_MAX_INFLIGHT` / `PLC_WEBGPU_SUBMIT_BATCH` differ (`arms.json` has every hash). Model: Qwen3.5-2B light tier,
full GPU, flash attention off, greedy, 512 tokens, three retained turns. Five arms x three interleaved runs (rotated
order), then a 10-cycle load/generate/unload loop per arm. Host: Boiler RTX 3060, headless Chrome 147, Node 22.23.5; the
resident service (omnivoice-boiler) was scaled to 0 by Infra at 14:51:02. All 15 runs and 5 leak loops completed, the
native counters attested every arm's policy, and all arms produced byte-identical text and token counts.

| arm (in flight, batch) | decode tok/s, turns 2-3, median (min-max, n=6) | vs shipped | first token short ms | queue wait ms/token |
| --- | --- | --- | --- | --- |
| unbounded, 32 | 26.9 (25.0-32.6) | 1.86x | 633 | 13.3 |
| 8, 32 | 22.4 (20.8-23.7) | 1.55x | 847 | 21.5 |
| 2, 64 | 19.2 (18.6-19.9) | 1.33x | 855 | 29.8 |
| 4, 32 | 18.8 (17.7-20.1) | 1.31x | 885 | 29.8 |
| 2, 32 (shipped policy) | 14.4 (14.2-15.4) | 1.00x | 903 | 43.4 |

Reading: the shipped bound of 2 with batch 32 decodes at 54% of the unbounded rate (a 46% loss), the same order as
Sonalon's 35% (their number also includes the padding and a different tool). Raising the bound to 8, or doubling the batch
to 64 at bound 2, recovers most of it. Caveat: every arm, including "unbounded", still drains the queue at each graph end,
so the retained v1q (no per-graph wait) may be faster still; stage 2 is needed to separate that and the owner-cleanup and padding effects.

Memory: peak GPU use over the pre-launch baseline is 1334-1349 MiB in every arm (loaded 1239-1241 MiB over the idle page),
wasm capacity 128 MiB in every arm, and after every unload (twice per run) the card returns to within 150 MiB of baseline in
all 15 runs; the load-unload-load check answered correctly every time. The queue bound does not change GPU memory at this scale.
In-flight high-water was 2, 4, 8, 29 for bounds 2, 4, 8, unbounded.

Anomaly to repeat, not a finding: the shipped arm's 10-cycle loop drifted up 633 MiB (3027 to 3660 MiB after unload), the other
arms stayed within +-30 MiB. The elevated baseline persisted into the next arms' pre-launch readings (3589 MiB) after the browser
closed, and per-run readings after a browser close returned to baseline, so an unattributed tenant on the card (nvidia-smi lists
no compute app; baseline wandered 2.8-3.7 GB across the window) is more likely than the build. Repeat the shipped leak loop in stage 2.

Limits: relative results on the dev binary only; absolute rates differ from production; CPU governor was powersave
(clocks vary, sampler rows are in each run file); Infra's own clock and release receipts are theirs to attach.
