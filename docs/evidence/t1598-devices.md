# T1598 — Safari drawing availability, 20 December 2026

## MacBook

Safari 27.0 on macOS 26.7.4 refused local drawing both online and after an
offline reload. In both cases the dialog explained why.

> Drawing is not available in Safari yet. On the Mac we tried, Safari stopped the page before a picture was drawn.

The prompt accepted focus and synthetic input. Draw stayed disabled, Cancel was
available, and neither download control was visible. The resource timing entries
contained zero Tiny SD requests. PLC deliberately blocks this path because two
earlier Safari attempts ended the web process before producing a picture
(T1596, T3065). We left that protection in place.

| UTC observation | Navigation | Mac load averages (1, 5, 15 minutes) | Service worker |
| --- | --- | --- | --- |
| 07:45:37 | First visit | 2.92, 2.49, 2.29 | activated |
| 07:45:55 | Server stopped, reload | 2.55, 2.43, 2.27 | activated |

The console had been idle for over two hours. A separate Chrome qualification
was downloading a model on the same host. These observations establish behavior
only. They provide no performance measurement.

### Method and limits

- Built a clean archive of `7be81bf552576e8874ed47a1fe66d4551ed7d6f3` with
  `DEPLOY_BRANCH=main` and the commit as `GITHUB_SHA`. Served the run kit
  on a dedicated Mac loopback origin using `scripts/serve.mjs`.
- Used AppleScript on one marked Safari tab to open the composer menu and
  Draw a picture. After the first probe, stopped the server. A local curl
  returned exit 7 and HTTP 000. Called `location.reload()` and repeated
  the check. Navigation reported reload, the prior document marker disappeared,
  and the same build and shell cache were active. This cut only the app origin.
  Other network access remained available.
- Removed the test origin's registration, caches, databases and storage, closed
  the marked tab and removed the temporary server files. No system settings
  changed. System Events reported UI elements enabled as false (T1968).
  Native keystrokes remain untested. Reduced motion was off.
- Raw receipts, page probe and verified SHA256SUMS are in
  `/cosmoshot/store/privatelocalchat/qualification/t1598-safari-20261220/`.

## iPhone 15 Pro advisory

The PLC preflight could not see this device on three attempts. At 07:43:45 UTC,
Infra's serial-specific USB recovery check under the mobile lane lock exited 3
because the device was absent from the USB bus (T3114). No phone session opened.

The earlier T214 Mobile Safari probe measured shader-f16 and limits of
1,073,741,824 bytes for both maxBufferSize and maxStorageBufferBindingSize.
The source is `/cosmoshot/store/cosmogenitor/iphone-webgpu-20261130/`.
Both checksums passed. Passing its recorded user-agent prefix to PLC's
`canRun({ok:true}, ua)` on the tested revision returned
`{ok:false, reason:"safari"}` (phone-policy.txt). That is a policy check.
A real phone visit to this drawing dialog and phone generation remain unverified.

This report covers local availability only. It establishes no result for a
connected image service, visual inspection, image quality or other devices.
