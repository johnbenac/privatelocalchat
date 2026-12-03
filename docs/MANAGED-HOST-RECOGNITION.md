# Standalone managed room host recognition

The T458 operator entry uses the T32 public browser client and its
`recognise` scope. The fixture client and assertion audience are both
`plc-t458-host`. The exact callback is
`https://t1797-receiver.invalid:18798/connect/return`.

Render the operator document with `node scripts/managed-host-page.mjs PROFILE.json`.
Serve it on the selected receiver on a dedicated operator path and at `/connect/return`
with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. Configure the
public issuer `provider` (including its pinned public roots), the selected
`bridgeOrigin`, and a same-origin JavaScript `adapterPath`. Serve the two browser modules from `/scripts/`, and serve the app and
vendored modules imported by the launcher from the same origin. Publish the
Noble verifier modules at the browser paths listed in `IDENTITY_PUBLISHED_FILES`
through `scripts/identity-assets.mjs`. The operator document uses the ordinary
build's scoped import map to resolve those modules. The guest
document has its own route and receives no operator module or credential.

The adapter exports `mountHost(root, { hostOrigin, authorize })`. It owns the
room profile and calls `authorize({ signal })` only for the selected transport.
T1803 uses `Bearer <base64url of UTF-8 signed assertion JSON>` for the
selected bridge. It is separate from the T1802 bridge-origin fixture. The
operator entry still needs the selected issuer registration and its signed
public trust documents for a hosted run.

The T32 client keeps the short-lived PKCE transaction in session storage
across the issuer navigation, removes it on return, and checks the single-use
code and state. The operator document verifies the signed issuer documents
and assertion before mounting room controls. The assertion is available only
in the operator document's transport closure until expiry or page departure.
