# Prepared interaction

In a PLC chat, open **Add files and more**, then **Prepared interaction**. Choose a
locally saved character and profile, and choose each declared variable. The app reopens the admitted record and
reverifies its package and retained resources. Bex in authored-profiles 1.2.0 is the
qualification input. Its bundle SHA-256 is
`96090b1ae3ba3fb717fed5de4529d4726ee6ad09e7c4f92a062b0777228a31c4`.

The prepared interpreter supports the `authored:prepared-v1` aspect at version
`1.0.0`. A step needs the current turn, a declared input label and an offered
variant. Conditions are conjoined equalities over the values chosen at the start.
The initial state and any transition target must satisfy their conditions. If the
initial condition does not match, the app may use a unique explicitly conditioned
exit with no input labels. Bex uses this rule for its pass choice. The run stops
after at most 16 accepted steps, one explicit model exit, or a terminal variant.
Input labels are literal choices. PLC's separate interrupt control cancels a
pending request.

A rendered prepared reply uses the package's declared text. Optional missing or
unsupported audio leaves the text available. Required unavailable resources
refuse the variant, and absent required bytes can refuse the package at intake.
PLC passes the resource metadata and verified bytes to its attributed audio
player. Play is explicit, and the player stops when the turn, record, or session
becomes stale. Dialogue in a prepared variant remains separate from the cue’s
accessible alternative. Bex’s cue has no transcript.

The model exit is an explicit request for the latest saved user message with the
already selected local model or configured provider. It uses the receiver-scoped
composer and the bound scheduled sender, including its ledger-only output and
audience restrictions. The composer supplies context already permitted for the
receiver. Admitted lore and writing guidance have their own context integration.
If the latest message cannot be shared with the character,
the model is never called. The chat and record versions are checked during the
asynchronous dispatch and before recording the reply. Cross-tab character changes
are fenced against the latest record version visible to the sending tab. Storage
notifications signal observed changes, and character storage and encounter writes
use separate coordination scopes. A remote interruption can
leave the provider outcome uncertain. Model exits require a saved conversation.

Closing, switching chats, locking the vault and reloading all end the in-memory
prepared interaction. A temporary chat can use a profile from its own temporary
character store. The prepared output itself is session-local and goes through no
ordinary chat message, transfer or backup format. The preview-only presentation
route cannot start a prepared interaction.

The interpreter tests cover stale steps, cycles, required and optional resources,
and attributed bytes. `node scripts/e2e.mjs prepared-interaction` drives admission,
choices, reload and generative requests through Chromium. Its loopback provider
is a protocol fixture for timing, not a model-quality test.

The shared encounter tests exercise two process-kill cuts around each plain
ledger update with five contenders and 20 repeats per cut. They check clean
recovery, guarded refusal, deduplicated registration, attribution, and an
unchanged ordinary transcript. The encrypted coverage uses four actors and a
cold vault reopen with the memory adapter, also repeated 20 times.
