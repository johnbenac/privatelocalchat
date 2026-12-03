# Connect a self-run Workspace

PLC can open a selected Workspace from a saved conversation through **+ → Workspace**.
The connection and exact attachment are held in the open dialog for the selected
receiving individual. They stay out of the conversation transcript, ordinary
attachments, backup, and model requests. Closing the dialog, changing the
conversation, or locking the vault clears the connection from that dialog.
Ordinary chat works without any Workspace configuration.

## Operator setup

For one device, unpack the neutral app or run-kit ZIP and start its optional
Node 22 launcher. The two origins are selected by the operator and contain no
credentials or paths.

```sh
node workspace-serve.mjs ./app https://workspace.example https://catalog.example 18172
```

Open the printed literal loopback address. For private certificates, configure
Node's trusted CA with `NODE_EXTRA_CA_CERTS` before starting the launcher.
For a separate HTTPS PLC web server, an operator can instead configure these
fixed routes on the same origin:

| PLC route prefix | Upstream path after stripping the prefix | Service |
| --- | --- | --- |
| `/workspace-connection/core` | `/.well-known/workspace` or `/workspace/v1/…` | Selected self-run Workspace |
| `/workspace-connection/catalog` | `/v1/catalog` or `/v1/catalog/records/…` | Selected private Platform catalog |

Mount each prefix to a fixed upstream. Preserve methods, request bodies and
Workspace grant headers. Set the upstream Host to the actual service origin
and validate its TLS certificate where applicable. Reject foreign Origin
values at the PLC origin and omit Origin when forwarding to the catalog,
which has no browser CORS mode. Keep caching disabled, preserve status and
reject redirects. Allow only JSON metadata and errors, and deliver exact bytes
as an octet-stream attachment. Reject browser navigation to the mounts and set
an isolated response policy with `nosniff` and `default-src 'none'; sandbox`.
Do not log Authorization headers or request bodies. Do not serve operator private configuration or grant files
from the static PLC directory. The published static PLC site does not mount
an operator's private services.

Provision a participant catalog bearer and a separate participant Workspace
bearer. Give each credential only the required audience and actions. The
dialog uses the expected installation ID and catalog source ID plus the
workspace, audience, grant ID and current epochs. Catalog visibility
describes discoverable metadata. Workspace independently authorizes all exact
reads and mutations.

## Selected operations

Select a recipient and a catalog entry with an authorized source reference.
PLC checks the current catalog record, retrieves the exact source revision
and verifies its byte length and SHA-256 under the Workspace grant, and
checks the catalog selection again. Entries without an exact source reference
can be seen as metadata. The attachment remains bound to the selected
conversation and recipient while the dialog is open.

The core text-artifact profile supports creating a new artifact, revising
an attached artifact, commenting on its exact revision, and retiring it
using the Workspace archive action. Retirement hides the artifact from
ordinary network reads while retaining operator history. Choose an action
and confirm the exact operation before PLC stages or submits it. A stale
revision shows a conflict. Denial stays distinct from a lost reply. Retry
the pending intent in the same dialog, or query its receipt, using the
original operation ID. Closing the dialog ends this in-memory session.
If a reply was lost, reconcile at the Workspace service before starting a
new intent.

The qualification pins Workspace core T1940 at
`b628af2ceb14df041176ad6f6504ac4b2eeb6fb3`, Workspace profile references
T1942 at `e46110fa547a63ed9f630622a9e4a2296a0d8cca`, and the Platform
catalog T1950 at `be1543f08f1cd986ce52a868febbe1393f690663`.
