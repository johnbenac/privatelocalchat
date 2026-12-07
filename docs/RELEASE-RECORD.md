# Public release record

`release-record.json` at the root of the repository is the one record this product publishes for the family source index: which commit is released, the licence, where the exact source archive is and its SHA-256, where the notices are, and the credit, licence and generated notice of every model the app can download. The shape is the family's release record contract (version 0.1.0-draft.3); the contract belongs to its owner and is not copied here.

## Where it is served

The build copies it to `/release-record.json` for the **site** target only (`scripts/build.mjs`): it is a statement about privatelocal.chat's release, so a downloaded copy (the `app` and `runkit` targets) does not carry it. The service worker does not save it (`tests/offline-precache.test.mjs`). `tests/release-record.test.mjs` holds the shape, the pins and the shipping rule.

## What it says about a release

- `release.commit` is the DEPLOYED commit and `release.version` is the version `/version.json` reports (the build's own version, not the release tag). The record is a file in the repository, so it can only name a commit that already exists: it names the one released before the commit that carries it, and each release needs a new record with it (new commit, time, source archive hash). So the commit that is deployed differs from the commit the record names by the record file itself (and by any commit that touches only documents): a record kept in its own repository cannot carry the hash of an archive that contains it. Business accepted this on 2026-12-07; the record is not generated at build time. Check with `git diff <named commit> <deployed commit> --stat`.
- `source.archive_url` is GitHub's archive of that commit. Its digest was taken from two downloads that agreed; GitHub generates the bytes, so check again before relying on it for a much later date.
- `models` lists a model only when its generated notice is published (`cdn.aiofourown.com/aiofourown/notices/<family>/<revision>/NOTICE.txt`): the entry needs the notice address and its SHA-256. Every model the app offers has an entry; a model the app no longer offers (a withheld tier such as `lfm`) has none, and its credit is moved out of the notices table into a "not offered" note in `THIRD-PARTY-NOTICES.md`.

## Making a new record

1. Take `commit`, `released_at` and `version` from `https://privatelocal.chat/version.json`.
2. Download `https://github.com/johnbenac/privatelocalchat/archive/<commit>.tar.gz` twice; the SHA-256 and byte count must agree.
3. For each model, hash the published `NOTICE.txt` of its revision.
4. Run the contract's `validateReleaseRecordText` on the file (from the aiofourown repository: `node -e` importing `contracts/release-records/0.1.0-draft.3/validate.mjs`), then `node --test tests/release-record.test.mjs`.

## In the app

Settings > About has "Licence, notices and model credits" (the licence text and `THIRD-PARTY-NOTICES.md`, served beside the app) and "Source code".
