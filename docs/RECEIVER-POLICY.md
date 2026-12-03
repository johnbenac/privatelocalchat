# What a receiving individual is told (T901)

A *receiving individual* is a participant of a conversation other than the person and the default assistant. A request made for one is composed on the device by the context composer (`docs/CONTEXT-COMPOSER.md`). This page is how the page side feeds that composer and how the person sees and changes what it may tell.

## What a receiver's request needs

| Input | Where the page gets it | Told only when |
|---|---|---|
| Lines of the conversation | the encounter records (`chat/encounters/`) | the individual is in the line's audience and the line's kind is allowed |
| Older lines with no record | the saved conversation | the person chose "include" (default: left out) |
| Memory, preferences, the chat's instructions | the assistant's stores and the chat | the person switched that one on (default: off); never memory in a temporary chat |
| Documents | the library documents the conversation's own messages carry (`chat/context/receiver-documents.mjs`) | the message that carried them is itself told; at most 20,000 characters each, never a picture |
| Package reports | retained authored evidence reopened from verified local character records | an exact audience handle is mapped to the receiver, its standing is allowed, and all inputs to a derived report are also permitted |
| Design and lore | not gathered here (the character store, T222/T902) | they belong to that individual |

## The saved policy

One key, `plc.receiverPolicy.v1`, class `setting` (kept in the vault when it is on), **format 1**. The optional revision field advances on every changed write under the existing lock. Legacy format-1 values default to revision zero (`docs/DATA-COMPATIBILITY.md`).

```json
{ "v": 1, "legacyTranscript": "exclude", "personal": { "memory": false, "preferences": false, "systemPrompt": false }, "standings": null, "handleMap": {} }
```

* Default is the safe one: nothing personal, older lines left out, `standings: null` (every kind of recorded line the audience already permits), no handle names.
* Anything unreadable or unknown falls back to that default for the request; a value written by a newer version (`v` above 1) is never rewritten by this one and the request uses the safe default.
* A handle is kept exactly as typed (never trimmed or rewritten) and a blank one is refused: it names nobody.
* Every change is one edit made under the Web Lock `plc-receiver-policy`, read fresh inside the lock and read back after the write, so two tabs never lose each other's change. A browser without Web Locks changes nothing and says so.

## The person's control

Settings, Data controls, "What a receiving individual is told": a switch for each personal item and for older lines, the kinds of recorded line, the list of names used in reports, a plain summary of what is told now, a counts-only preview for a receiver of the open conversation, and "Restore the safe choices" (asks first through the app's own dialog). Each change is saved at once and the result is said in words. Ordinary permitted work proceeds without a prompt per call: the saved policy is applied at the boundary.

A package report arrives labelled as unverified and has no encounter authority.
The saved local source version, current receiver binding, and sharing policy are
checked immediately before sending the request and again before saving its reply. An observed policy edit invalidates the old request even if the person restores the earlier choices.
A reply using package reports is saved for its receiver alone and omitted from
later context, so removing a mapping also prevents indirect reuse of that reply.
Standalone and temporary conversations retain their existing behavior.

## Not here

Binding private documents, metadata queries and live feeds (DATA-SOURCES, platform T797); admitted design and lore from the character store; automatic turns and broader per-individual scheduling (T442); a different policy per conversation or per individual (one saved policy for the person); backing the policy up or moving it with a transfer (T428).

## Evidence

`tests/receiver-policy.test.mjs` (pure policy, the store under interleaved edits with 20 repeats, the summary), `tests/receiver-policy-sender.test.mjs` (the real sender with a stand-in provider that records exactly the request it is handed, for each policy), `tests/e2e/receiver-policy.e2e.mjs` (a real browser driving the visible controls). The receiver-policy suite uses a stand-in provider and synthetic data at the sender boundary. The package-report browser suite exercises visible sharing controls and the real on-device request. The report-feed browser suite separately chooses a named receiver through Settings and checks the actual on-device request.
