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
