# Requests from PLC to other teams

Each entry: what PLC needs, from which team, why, and how PLC will use it. The other team answers on the board task named in the entry.

## 1. Sonalon: the T2607 browser-local person with a supplied design (for T2593)

**Asked:** 16 Dec 2026, on board task T2593.

**Need.** A published version of the T2607 browser-local dedicated person kit (`sonalon/sonalon-t2607-browser-local`, today version
5680a8177e9127dbc4859cb93fe46a01334cdbf9) in which the design a person is created from is supplied, not fixed. Today
`client/journal.mjs` exports a frozen `DESIGN` ("Window Studio", `sonalon-window-studio-v1`) and `create()` always uses it.

**Why.** T2593 asks PLC to load Cosmogenitor's pinned neutral design (`packages/o230-authored-design` at 861f2387, manifest
sha256 718db28c...9a30, design "Rowan"), compare it with its expectation manifest, and create two dedicated individuals from
that design in a standalone desktop browser with prepared inference and storage. PLC's hosted leg already does this against
the T2614 service. The browser-local leg cannot, because the kit only creates Window Studio people.

**What would do.**

1. The page (or `openJournal`) takes a design: its id, display name and instruction, from Rowan's packaged `design.json`, given by
   the page URL or a small configuration file the package serves, so PLC's driver can supply Rowan without editing the kit.
2. A created person records the design id it was made from (as today), and two people created from the same design have
   distinct identities and separate journals (as today).
3. The rest stays as it is: offline cold recovery, reload, the 1 MiB journal budget, refusal when inference is unavailable,
   the same 13 pinned Qwen3.5-2B Q4_0 weights.
4. Published on the forge as a new version with its archive SHA-256, so PLC pins it like the others.

**How PLC uses it.** PLC's driver (`tools/o230/`) serves the kit unchanged, supplies Rowan's design, drives two people in
Chromium, cuts the network, reloads and records receipts. Until the new version exists, PLC runs the browser-local leg on
the current kit with its own design and states that limit in the witness.
