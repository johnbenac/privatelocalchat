# Upgrade from issuer-client draft.1

- Keep your existing pinned issuer root keys and signature verifier. Discovery,
  rollover and authorization query names are unchanged. Verify the signed
  assertion before using its claims.
- The issuer exchange client reads at most 32 KiB of UTF-8 JSON and refuses
  bearer fields for recognition-only scopes. Its recognition expiry is the
  earlier of the response timestamp and the signed assertion timestamp.
- The hosted page switches to recoverIdentity(recoveryPhrase).
  The draft.1 account-ID and code request is refused after cutover. Signed-in
  passkey holders can create a phrase with createRecoveryPhrase().
  Only a restricted recovery session can enroll the replacement passkey.
- The client keeps application bearer authority in memory. Recognition-only
  flows keep no bearer. Draft.2 does not change the application callback
  parameters or the redirect URI.
- Apps may capture the absolute callback URL in memory, clear its query from
  browser history and call finishHandoff(config, { callbackUrl }). Keep the
  browser on the configured callback origin and path until exchange finishes.
