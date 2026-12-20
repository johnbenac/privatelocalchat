# T1598 · Offline drawing, 20 December 2026

## Run conditions

The test used a fresh run-kit build of PLC 2.0.0 at
`7be81bf552576e8874ed47a1fe66d4551ed7d6f3`, served on loopback through an SSH
forward. The MacBook had an Apple M3 Pro with 12 CPU cores and 18 GiB of
unified memory. Headless Chrome 159.0.8154.108 exposed Apple Metal 3 with
`shader-f16`. Its dedicated, disposable profile used `--unlimited-storage`
because the managed browser's session-only quota would prevent installation.
The Linux comparison on boiler found no `shader-f16` on the RTX 3060 adapter
in Chromium headless shell 147 and 153. Neither Linux probe drew a picture.

## Procedure

1. In a new profile, open **Draw a picture**, choose **Download the model**
   and accept the size and licence prompt. Let PLC download and verify
   1,093,337,150 bytes of Tiny SD weights. Wait for the service worker to
   control the page and for the saved app to report ready.
2. Close and reopen the panel while online. Check the saved copy for the
   ONNX Runtime Web 1.31.1 module, glue and both WebAssembly parts.
3. Stop the origin server and close its connections. Set the browser context
   offline through Playwright. Reload in the same tab. Require an absent
   in-memory marker, a retained session marker, a new time origin after the
   cut, a reload navigation with zero transfer, and failed uncached fetches
   of the version probe and remote model URL.
4. Open **Draw a picture** after reloading. Enter the synthetic prompt
   “A lighthouse on a cliff at dusk, oil painting”, seed 42 and eight steps.
   Draw, open **Details** and read the resulting image blob and message record.

## Result and limits

**Passed with the online panel reopen.** The runtime cache was empty immediately
after the model download. All four runtime files were present after reopening
the panel online. This run therefore does not show that downloading the weights
alone is sufficient. The offline reload met all the checks above. The drawing
used Tiny SD revision `bcb34e52bbb5`, sampler `ddim-tiny-sd/1` and guidance
7.5. The rendered PNG was 512 × 512 pixels and 518,950 bytes. Its SHA-256
matched the saved message record,
`1f55e178e9a55c5933bb0ada035b6c97578aaa12a94b2e5a5e39ae277701ef33`.

The Mac was lightly loaded, with an initial one-minute load average of 2.32
on 12 cores. The download took about 181 seconds including polling at
15-second intervals. A separate Safari check overlapped the download.
The offline drawing took 27.4 seconds from clicking Draw to detecting the
image, including automation overhead. During drawing the sampled one-minute
load averages were 2.36–2.85, after the Safari check had finished.
These are observations from one run, not a performance benchmark.

The network cut applied to the browser context and app origin. The Mac
remained connected for automation. The test did not restart the browser,
measure image quality, establish that anyone inspected the picture or that
the model understood it, or qualify other devices or later builds.

Retained synthetic evidence is in the PLC qualification store under
`t1598-offline-20261220/`. It includes the Playwright driver, cut and reload
checks, browser result, load samples, screenshots, PNG and SHA-256 manifest.
The driver is separate from the automatic browser sweep because it downloads
the real weights and needs a compatible GPU.

## Retest after the cache fix · 20 December 2026

**Passed without reopening the panel.** This run used the same Mac, browser
version, launch options and drawing settings in another disposable profile.
The run-kit build was based on
`036252bab50be441c794ac8756a5326b95393daa` plus the retained `source.patch`
(SHA-256 `1b270cb7e08966baf038b6579201eddf1f32745e857f163c3da97771deb5a700`).
The build stamp identifies the base. The patch includes the provider changes
and the change that fetches the drawing runtime when the model becomes ready
while the panel is open. An initial automation attempt timed out dismissing
the startup reminder before downloading anything. The driver retried in a new
tab of the same test profile after confirming that the reminder had gone.

All four runtime files were present in the saved copy with the original panel
still open. We waited for those files before disconnecting. This does not test
a connection lost while the runtime is still arriving. With the origin stopped
and browser context offline, both the reload before drawing and a second
reload after drawing passed the checks in step 3 above. The reloaded image
decoded at 512 × 512. Its 518,950 bytes hashed to the same value as the
message record, the PNG captured before reloading and the original run above.

The Mac remained lightly loaded. The one-minute average started at 1.89 on
12 cores and reached 3.02 during the run. The download took about 105 seconds
with 15-second polling. Drawing took 26.4 seconds including automation, with
one-minute load samples between 2.41 and 2.69. The second evidence bundle,
`t1598-offline-fixed-20261220/`, retains the patch, driver, load samples, both
reload checks, screenshots, PNG and SHA-256 manifest.
