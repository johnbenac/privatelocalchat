# Snapshots behind the real fixtures

Point-in-time copies of public data, kept so the real fixtures here can be checked against bytes without a network and without
a temporary folder. **The authority for each is its live URL or its owner, not the copy.** A fixture pins only the digest and
size of the copy; it does not claim the live URL still serves those bytes. `SHA256SUMS` verifies the copies.

| File | Source | Owner | Taken |
| --- | --- | --- | --- |
| `cosmogenitor-v2.json` | https://cosmogenitor.com/discovery/v2.json (format 2 feed, published_at 2026-11-18T17:03:24Z) | Cosmogenitor | 2026-11-19, supplied by aiofourown |
| `cosmogenitor-v2-earlier-1659GMT.json` | same URL as served 2026-11-18 16:59 GMT (published_at 2026-11-18T16:37:37Z) | Cosmogenitor | supplied by aiofourown |
| `lantern-keeper-r1.json`, `ferry-clerk-r1.json` | exact bytes at https://cdn.aiofourown.com/cosmogenitor/data/<name>/r1/<name>.json (immutable revision paths), AGPL-3.0-only | Cosmogenitor | supplied by aiofourown |
| `discovery-listings.json` | https://aiofourown.com/api/discovery/v1/listings (changes whenever a source refreshes) | aiofourown | supplied by aiofourown |
| `sonalon-discovery-v1.json` | https://sonalon.com/discovery/v1.json (v1 feed, published_at 2026-11-16T18:34:29Z, 8029 bytes) | Sonalon | fetched 2026-11-19 by platform |
