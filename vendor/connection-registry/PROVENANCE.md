# Provenance

Both trees were taken with `git archive 1c3222dc4f050bea8234fc9da5e6ff311655f258 contracts/connections/0.1.0-draft.4 contracts/resource-profiles/0.1.0-draft.6`
from the platform repository, `contracts/` stripped, and each verifies against its own `SHA256SUMS` here (the package's tests do it). They contain
Cosmogenitor's 58 endpoint-identity vectors (`connections/0.1.0-draft.4/vectors/`), supplied by them for this contract, and a pinned baseline of their
T208 code hashes. The entry point `index.mjs`, `PACKAGE.json`, `package.json`, the tests and the documents outside the two trees are this repository's own.
