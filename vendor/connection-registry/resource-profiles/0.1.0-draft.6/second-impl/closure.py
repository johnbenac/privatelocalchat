#!/usr/bin/env python3
import json
import sys
from typing import Any, Dict, List, Optional, Tuple


def sort_key_entry(entry: Dict[str, Any]) -> Tuple:
    """Sort key for entries with id: id, revision, role (empty if absent), sha256/expected, found."""
    role = entry.get("role", "")
    sha256 = entry.get("sha256", entry.get("expected", ""))
    found = entry.get("found", "")
    return (entry["id"], entry["revision"], role, sha256, str(found))


def sort_key_unsupported(entry: Dict[str, Any]) -> Tuple:
    """Sort key for unsupported entries: profile + version concatenated."""
    return (entry["profile"] + entry["version"],)


def main() -> None:
    data = json.load(sys.stdin)
    doc = data["doc"]
    available = data.get("available") or []
    supported_profiles = data.get("supportedProfiles") or []
    supported_runtimes = data.get("supportedRuntimes")
    runtimes_supplied = supported_runtimes is not None
    if not runtimes_supplied:
        supported_runtimes = []
    pinned_executables_list = data.get("pinnedExecutables")
    if pinned_executables_list is None:
        pinned_executables = set()
        pins_supplied = False
    else:
        pinned_executables = set(pinned_executables_list)
        pins_supplied = True

    resource = doc["resource"]
    artifacts = doc.get("artifacts", [])
    dependencies = doc.get("dependencies", [])
    requires = doc.get("requires", [])
    runtime = doc.get("runtime")

    resource_id = resource["id"]
    resource_revision = resource["revision"]
    resource_kind = resource["kind"]

    available_by_key: Dict[Tuple[str, str, str], List[Dict[str, Any]]] = {}
    for entry in available:
        key = (entry["id"], entry["revision"], entry.get("role", ""))
        available_by_key.setdefault(key, []).append(entry)

    missing = []
    mismatched = []
    size_mismatch = []
    kind_mismatch = []
    kind_unconfirmed = []
    unpinned = []
    unsupported_required = []
    unsupported_optional = []
    optional_missing = []
    unavailable_remote = []

    for dep in dependencies:
        dep_id = dep["id"]
        dep_revision = dep["revision"]
        dep_role = dep.get("role", "")
        dep_sha256 = dep["sha256"]
        dep_bytes = dep["bytes"]
        dep_kind = dep["kind"]
        dep_need = dep["need"]

        key = (dep_id, dep_revision, dep_role)
        held_copies = available_by_key.get(key, [])

        if not held_copies:
            entry = {
                "id": dep_id,
                "revision": dep_revision,
                "sha256": dep_sha256,
                "bytes": dep_bytes,
                "kind": dep_kind,
            }
            if dep_role:
                entry["role"] = dep_role
            if dep_need == "required":
                missing.append(entry)
            elif dep_need == "optional":
                optional_missing.append(entry)
            elif dep_need == "optional-remote":
                unavailable_remote.append(entry)
            continue

        any_good = False
        for held in held_copies:
            held_sha256 = held["sha256"]
            held_bytes = held.get("bytes")
            held_kind = held.get("kind")

            if held_sha256 != dep_sha256:
                entry = {
                    "id": dep_id,
                    "revision": dep_revision,
                    "expected": dep_sha256,
                    "found": held_sha256,
                }
                if dep_role:
                    entry["role"] = dep_role
                mismatched.append(entry)
                continue

            if held_bytes is not None and held_bytes != dep_bytes:
                entry = {
                    "id": dep_id,
                    "revision": dep_revision,
                    "sha256": dep_sha256,
                    "expected": dep_bytes,
                    "found": held_bytes,
                }
                if dep_role:
                    entry["role"] = dep_role
                size_mismatch.append(entry)
                continue

            if held_kind is not None and held_kind != dep_kind:
                entry = {
                    "id": dep_id,
                    "revision": dep_revision,
                    "sha256": dep_sha256,
                    "expected": dep_kind,
                    "found": held_kind,
                }
                if dep_role:
                    entry["role"] = dep_role
                kind_mismatch.append(entry)
                continue

            if pins_supplied and held_kind is None:
                entry = {
                    "id": dep_id,
                    "revision": dep_revision,
                    "sha256": dep_sha256,
                    "expected": dep_kind,
                }
                if dep_role:
                    entry["role"] = dep_role
                kind_unconfirmed.append(entry)
                continue

            any_good = True

        if any_good and dep_kind == "executable" and pins_supplied:
            if dep_sha256 not in pinned_executables:
                entry = {
                    "id": dep_id,
                    "revision": dep_revision,
                    "sha256": dep_sha256,
                }
                if dep_role:
                    entry["role"] = dep_role
                unpinned.append(entry)

    if resource_kind == "executable" and pins_supplied:
        for artifact in artifacts:
            if artifact["sha256"] not in pinned_executables:
                unpinned.append({
                    "id": resource_id,
                    "revision": resource_revision,
                    "sha256": artifact["sha256"],
                })

    supported_profile_set = {(p["profile"], p["version"]) for p in supported_profiles}
    for req in requires:
        profile = req["profile"]
        version = req["version"]
        need = req["need"]
        if (profile, version) not in supported_profile_set:
            entry = {"profile": profile, "version": version}
            if need == "required":
                unsupported_required.append(entry)
            elif need == "optional":
                unsupported_optional.append(entry)

    unsupported_runtime = None
    if runtime and runtimes_supplied:
        supported_runtime_set = {(r["engine"], r["version"]) for r in supported_runtimes}
        if (runtime["engine"], runtime["version"]) not in supported_runtime_set:
            unsupported_runtime = {"engine": runtime["engine"], "version": runtime["version"]}

    missing.sort(key=sort_key_entry)
    mismatched.sort(key=sort_key_entry)
    size_mismatch.sort(key=sort_key_entry)
    kind_mismatch.sort(key=sort_key_entry)
    kind_unconfirmed.sort(key=sort_key_entry)
    unpinned.sort(key=sort_key_entry)
    unsupported_required.sort(key=sort_key_unsupported)
    unsupported_optional.sort(key=sort_key_unsupported)
    optional_missing.sort(key=sort_key_entry)
    unavailable_remote.sort(key=sort_key_entry)

    blocks_ready = (
        missing or mismatched or size_mismatch or kind_mismatch or kind_unconfirmed or
        unpinned or unsupported_required or (unsupported_runtime is not None)
    )
    ready = not blocks_ready

    report = {
        "ready": ready,
        "missing": missing,
        "mismatched": mismatched,
        "sizeMismatch": size_mismatch,
        "kindMismatch": kind_mismatch,
        "kindUnconfirmed": kind_unconfirmed,
        "unpinned": unpinned,
        "unsupportedRequired": unsupported_required,
        "unsupportedRuntime": unsupported_runtime,
        "optionalMissing": optional_missing,
        "unavailableRemote": unavailable_remote,
        "unsupportedOptional": unsupported_optional,
    }

    json.dump(report, sys.stdout, separators=(",", ":"), sort_keys=False)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()