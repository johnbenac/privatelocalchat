# Private conversation host

Run a conversation turn from a local program with the same turn composer and
provider invocation the PLC browser uses. The Node 22+ host binds to
`127.0.0.1` and works from the source checkout without a site build or Platform
account. It serves one JSON endpoint for an operator-selected compute route.

## Run a turn

Start your selected model server on loopback first. Give PLC its provider base
address and model name. The model name below is an example of an alias that the
operator sets on their own local model server.

```sh
PLC_TURN_PROVIDER=http://127.0.0.1:18173/v1 \
PLC_TURN_MODEL=smollm2-135m \
node scripts/private-conversation-host.mjs
```

Send a turn to the printed address.

```sh
curl -fsS http://127.0.0.1:18172/v1/turn \
  -H 'Content-Type: application/json' \
  -d '{"systemPrompt":"Answer briefly.","messages":[{"role":"user","content":"What is 2 + 2?"}]}'
```

The response includes the model's `text` and `finishReason`. Bring prior user
and assistant turns in `messages` for a follow-up. A user message can include
an `attachments` list with `name` and already-resolved `text` for each document.
PLC composes the text blocks through the same document projection as the
browser. The caller keeps conversation history and chooses the text to send.

Set `PLC_TURN_PORT` to change the loopback listening port. The default upstream
format is `chat`. Set `PLC_TURN_FORMAT` to `responses` or `anthropic` as
appropriate. For an explicitly selected HTTPS provider, set any required
`PLC_TURN_TOKEN` in the process environment. `PLC_TURN_AUTH_STYLE` accepts
`bearer`, `api-key`, and `x-api-key` when the upstream format permits a
choice. HTTP provider URLs require a literal loopback address. The provider
configuration belongs to the operator and stays outside requests and replies.

## Boundaries

The host is for local processes that can reach the loopback listener. It
checks the `Host` header and rejects browser-origin requests. Keep the
listener on loopback. Requests accept up to 256 KiB of JSON and 100 messages.
The host aborts an in-flight provider call after 120 seconds or when the
client disconnects. The selected compute service receives the composed text,
and any format retry stays on that same service. The host refuses upstream redirects.

The private host has no server-side conversation repository. The browser host
continues to own its encrypted vault, local model choice, UI, and character
and participant controls. The endpoint supplies a plain text turn with optional
resolved documents. Images and voice stay in the browser host.

Run the provider-boundary and concurrent-call checks with
`node --test tests/private-conversation-host.test.mjs`.


## Released inputs and selected adapter behavior

- T784 portable connections draft.4 is pinned to Platform
  `1c3222dc4f050bea8234fc9da5e6ff311655f258`. A host selects the compute
  destination and resolves transport credentials outside the turn. The
  loopback host accepts literal loopback for HTTP and requires query-free URLs.
- T785 common invocation draft.6 is pinned to Platform
  `1dae29e1390a50823d72f88540851778979f3e9e`. The shared text invoker maps
  the PLC attempt and retry relation to the local synchronous invocation
  envelope. The selected provider adapter takes the enclosed model and
  messages and handles the provider's own wire format. Job mode, responder
  reconciliation, and streaming invocation envelopes are outside the
  private endpoint's selected request and response contract.
- T797 repository adapters are pinned to Platform
  `f2b3c8f1c5eb0ce001995312691625149bdf199e`. The shared turn uses the
  host's confirmed write port before browser dispatch. The browser host
  supplies its existing thread and vault repositories. The private host
  runs caller-supplied turns and keeps no transcript between requests.
  The Sonalon keeper SQLite adapter stays with its own record model.
