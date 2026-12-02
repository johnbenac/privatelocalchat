# Vendoring connection-registry

Rules: `/cosmoshot/tools/docs/VENDORING.md`. In short, for an application that takes version `1.0.0`:

    # 1. fetch and unpack the published package into the application (path of your choice, never edited afterwards)
    /usr/bin/python3 /cosmoshot/tools/ops/vendor_check.py pin --root . --name connection-registry --owner platform --version 1.0.0 \
        --path vendor/connection-registry --license AGPL-3.0-only --package-type generic \
        --package-file connection-registry-1.0.0.tar.gz --package-sha256 <digest from the forge>
    # 2. the offline drift check, which an application runs in its own tests (exit 0 means every file is the pinned file)
    /usr/bin/python3 /cosmoshot/tools/ops/vendor_check.py check --root .
    # 3. when taking a pin or periodically
    /usr/bin/python3 /cosmoshot/tools/ops/vendor_check.py check --root . --fetch

A vendored copy is never edited: `check` reports the file that differs, is missing or was added. Take a new version with one commit that replaces
the folder and runs `pin` again. The vendored folder keeps the layout of this package (`index.mjs`, `connections/...`, `resource-profiles/...`),
because the registry imports the T783 validator by a relative path.
