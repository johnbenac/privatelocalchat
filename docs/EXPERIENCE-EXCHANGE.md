# Selected experience exchange

An operator can run PLC with a local bridge to one qualified T435 mailbox.
The bridge keeps the recipient grant in the Node process. The browser receives
the selected scope and exact report bytes through its own loopback origin.

Build PLC and run the operator bridge with Node 22.

```sh
node scripts/experience-exchange-serve.mjs DIST PRIVATE_CONFIG PORT
```

The private configuration contains `origin`, `bearerFile` and `scope`. The
scope has `stream`, `publisher`, `recipient`, `epoch` and `sourceSystem`.
Give both private files mode 0600 and keep them outside the served directory.
For a private HTTPS operator, configure Node's trusted CA for that operator.
The browser uses the printed literal loopback URL. The bridge exposes recipient
operations only and uses neither browser cookies nor browser credentials.

Open a saved conversation with an admitted named agent. Under Settings and
Data, choose **Receive selected reports**, select the agent and attach the
operator mailbox. The scope is shown before preview, and each mailbox scope binds to one local conversation and agent. Preview verifies one
report and changes no decision. Accept, refuse, or acknowledge withdrawal
explicitly. The receiving conversation writer stores the local operation and
its current report projection before native admission and checkpoint.
After a lost acknowledgement or restart, reattach the same scope and retry
the pending decision. The writer verifies the original receipt and uses the
existing local operation. If the service is ahead of the saved local cursor and
there is no matching pending effect, the app holds the exchange for review.
A scoped snapshot cannot create local history or move the cursor by itself.
Keep the earlier receiving profile or use a newly provisioned scope.

Accepted reports are private to the chosen receiving individual. They never
enter the shared transcript. The optional private question uses the loaded
on-device model, with current source and recipient checks before and after
generation. It composes only permitted report text using the T429 audience
and derivation rules. Corrected or withdrawn content cannot become a current
source. The answer is shown in the private dialog. Disconnecting, changing the
conversation, or locking the vault ends the tab's approval. Ordinary chat
remains available when exchange is disabled or unreachable.

Conversation deletion removes the owned report data. A portable backup
does not transfer this private connection, its effects or its authority.
The service's receipt confirms its stored decision. It does not attest what
a model inferred.
