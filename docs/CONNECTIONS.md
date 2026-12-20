# Identity connections

An identity connection lets a configured issuer recognise you in Private Local
Chat. You can keep using on-device chat without signing in. The encrypted vault
and its passkeys are managed in Settings under Security. A connection gives
the issuer no authority over either.

## Connect or unlink

Open **Settings > Connections** and choose **Connect** beside an issuer. The
issuer handles sign-in and sends the tab back. If your encrypted vault is
locked, unlock it with your existing local method to save the link. Each
browser profile and site address keeps its own links.

A saved link includes the issuer, the identifier it assigned to this app, and
the link time. The list is available without contacting the issuer. Choose
**Unlink** to remove a saved link from this browser. Your chats, vault and
passkeys stay available. To manage the account itself, visit the issuer.

## Configure a site

Follow [the site configuration reference](APP-CONFIG.md#identity-providers)
to register the exact HTTPS origin and `/connect/return` callback with the
issuer and pin its public signing roots. An empty issuer list keeps the build
provider-free. The app uses a short-lived, single-use code bound to the tab
via PKCE and verifies the issuer's signed discovery, keys and recognition
assertion before saving a link.

Keep the callback response out of caches and use `Referrer-Policy: no-referrer`.
Exclude callback query strings from analytics and request diagnostics. The
browser removes the query early, after the initial HTTPS request reaches the
site operator. See [data handling](DATA-HANDLING.md#n-identity-connections).

## Confirm two sign-ins on this device

If both providers give you a signed correspondence statement, you can keep a
receipt in your encrypted vault. Under **Settings > Connections**, choose
**Choose statement** and select the JSON file. Review the two providers and
identifiers before confirming. This records that you said both sign-ins are
yours. It leaves accounts, sessions, permissions, payments and chats alone.
Unlink either connection to remove the confirmation. The receipt is excluded
from chat files, backups and share links.

This option requires two different linked providers and an unlocked encrypted
vault with write access. Both providers must use the same app client ID. The
app checks their signed discovery documents and key sets offline, then checks
both signatures, the exact linked subjects, audience, scope and expiration.
The receipt only appears while verification still succeeds. Sign in again to
refresh stale public documents. The file limit is 64 KiB, with at most 16 KiB
per signed half.

The verifier and synthetic vectors come from Platform's
[0.1.0-draft.1 contract](../tests/fixtures/correspondence/CONTRACT.md) at
`e634aba3c115ebe81c88b3e0d7338b0608174f1f`. Only the import paths change.
The build checks the verifier digest before mapping its hash library to the
existing issuer package. Run `node --test tests/correspondence.test.mjs` and
`npm run e2e -- correspondence`. The draft defines no public issuance route.
