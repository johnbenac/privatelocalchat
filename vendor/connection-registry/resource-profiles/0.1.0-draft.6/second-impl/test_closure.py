#!/usr/bin/env python3
import json
import subprocess
import os
import sys


def run_test(name: str, input_data: dict) -> dict:
    proc = subprocess.run(
        [sys.executable, "closure.py"],
        input=json.dumps(input_data).encode(),
        capture_output=True,
        cwd=os.path.dirname(os.path.abspath(__file__)),
    )
    if proc.returncode != 0:
        print(f"FAIL {name}: exit {proc.returncode}, stderr: {proc.stderr.decode()}")
        return {}
    try:
        return json.loads(proc.stdout.decode())
    except json.JSONDecodeError as e:
        print(f"FAIL {name}: invalid JSON output: {e}")
        print(f"stdout: {proc.stdout.decode()}")
        return {}


def assert_equal(name: str, actual: dict, expected: dict) -> bool:
    if actual == expected:
        print(f"PASS {name}")
        return True
    else:
        print(f"FAIL {name}")
        print(f"  Expected: {json.dumps(expected, separators=(',', ':'))}")
        print(f"  Actual:   {json.dumps(actual, separators=(',', ':'))}")
        return False


# Test 1: Basic missing required dependency
test1_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "required"}
        ],
    },
    "available": [],
    "supportedProfiles": [],
}
test1_out = {
    "ready": False,
    "missing": [{"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert"}],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 2: Mismatched digest
test2_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "required"}
        ],
    },
    "available": [
        {"id": "resource:dep1", "revision": "1", "sha256": "b" * 64, "bytes": 100, "kind": "inert"}
    ],
    "supportedProfiles": [],
}
test2_out = {
    "ready": False,
    "missing": [],
    "mismatched": [{"id": "resource:dep1", "revision": "1", "expected": "a" * 64, "found": "b" * 64}],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 3: Size mismatch
test3_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "required"}
        ],
    },
    "available": [
        {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 200, "kind": "inert"}
    ],
    "supportedProfiles": [],
}
test3_out = {
    "ready": False,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [{"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "expected": 100, "found": 200}],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 4: Kind mismatch
test4_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "required"}
        ],
    },
    "available": [
        {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "executable"}
    ],
    "supportedProfiles": [],
}
test4_out = {
    "ready": False,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [{"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "expected": "inert", "found": "executable"}],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 5: Kind unconfirmed with pins
test5_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "required"}
        ],
    },
    "available": [
        {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100}
    ],
    "supportedProfiles": [],
    "pinnedExecutables": ["x" * 64],
}
test5_out = {
    "ready": False,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [{"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "expected": "inert"}],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 6: Unpinned executable dependency
test6_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "executable", "need": "required"}
        ],
    },
    "available": [
        {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "executable"}
    ],
    "supportedProfiles": [],
    "pinnedExecutables": ["b" * 64],
}
test6_out = {
    "ready": False,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [{"id": "resource:dep1", "revision": "1", "sha256": "a" * 64}],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 7: Unpinned own executable artifact
test7_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "executable", "class": "application-code", "revision": "1"},
        "artifacts": [
            {"role": "main", "sha256": "a" * 64, "bytes": 100, "mediaType": "application/octet-stream"}
        ],
        "dependencies": [],
        "runtime": {"engine": "python", "version": "3.11"},
    },
    "available": [],
    "supportedProfiles": [],
    "pinnedExecutables": ["b" * 64],
}
test7_out = {
    "ready": False,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [{"id": "resource:test", "revision": "1", "sha256": "a" * 64}],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 8: Unsupported required profile
test8_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [],
        "requires": [{"profile": "provisional/cap/foo", "version": "1", "need": "required"}],
    },
    "available": [],
    "supportedProfiles": [],
}
test8_out = {
    "ready": False,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [{"profile": "provisional/cap/foo", "version": "1"}],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 9: Unsupported optional profile
test9_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [],
        "requires": [{"profile": "provisional/cap/foo", "version": "1", "need": "optional"}],
    },
    "available": [],
    "supportedProfiles": [],
}
test9_out = {
    "ready": True,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [{"profile": "provisional/cap/foo", "version": "1"}],
}

# Test 10: Unsupported runtime
test10_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "executable", "class": "application-code", "revision": "1"},
        "artifacts": [],
        "dependencies": [],
        "runtime": {"engine": "python", "version": "3.11"},
    },
    "available": [],
    "supportedProfiles": [],
    "supportedRuntimes": [{"engine": "python", "version": "3.10"}],
}
test10_out = {
    "ready": False,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": {"engine": "python", "version": "3.11"},
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 11: Optional missing
test11_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "optional"}
        ],
    },
    "available": [],
    "supportedProfiles": [],
}
test11_out = {
    "ready": True,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [{"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert"}],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 12: Unavailable remote
test12_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "optional-remote"}
        ],
    },
    "available": [],
    "supportedProfiles": [],
}
test12_out = {
    "ready": True,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [{"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert"}],
    "unsupportedOptional": [],
}

# Test 13: Bad copy hiding behind good one (bad first)
test13_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "required"}
        ],
    },
    "available": [
        {"id": "resource:dep1", "revision": "1", "sha256": "b" * 64, "bytes": 100, "kind": "inert"},
        {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert"},
    ],
    "supportedProfiles": [],
}
test13_out = {
    "ready": False,
    "missing": [],
    "mismatched": [{"id": "resource:dep1", "revision": "1", "expected": "a" * 64, "found": "b" * 64}],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 14: Bad copy hiding behind good one (good first)
test14_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "required"}
        ],
    },
    "available": [
        {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert"},
        {"id": "resource:dep1", "revision": "1", "sha256": "b" * 64, "bytes": 100, "kind": "inert"},
    ],
    "supportedProfiles": [],
}
test14_out = {
    "ready": False,
    "missing": [],
    "mismatched": [{"id": "resource:dep1", "revision": "1", "expected": "a" * 64, "found": "b" * 64}],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 15: Role differentiation
test15_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "role": "tokenizer", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "required"},
            {"id": "resource:dep1", "revision": "1", "role": "worker", "sha256": "b" * 64, "bytes": 200, "kind": "inert", "need": "required"},
        ],
    },
    "available": [
        {"id": "resource:dep1", "revision": "1", "role": "tokenizer", "sha256": "a" * 64, "bytes": 100, "kind": "inert"},
    ],
    "supportedProfiles": [],
}
test15_out = {
    "ready": False,
    "missing": [{"id": "resource:dep1", "revision": "1", "role": "worker", "sha256": "b" * 64, "bytes": 200, "kind": "inert"}],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 16: Sorting by id, revision, role, sha256, found
test16_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:b", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "required"},
            {"id": "resource:a", "revision": "2", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "required"},
            {"id": "resource:a", "revision": "1", "role": "z", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "required"},
            {"id": "resource:a", "revision": "1", "role": "a", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "required"},
            {"id": "resource:a", "revision": "1", "sha256": "b" * 64, "bytes": 100, "kind": "inert", "need": "required"},
            {"id": "resource:a", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "required"},
        ],
    },
    "available": [],
    "supportedProfiles": [],
}
test16_out = {
    "ready": False,
    "missing": [
        {"id": "resource:a", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert"},
        {"id": "resource:a", "revision": "1", "sha256": "b" * 64, "bytes": 100, "kind": "inert"},
        {"id": "resource:a", "revision": "1", "role": "a", "sha256": "a" * 64, "bytes": 100, "kind": "inert"},
        {"id": "resource:a", "revision": "1", "role": "z", "sha256": "a" * 64, "bytes": 100, "kind": "inert"},
        {"id": "resource:a", "revision": "2", "sha256": "a" * 64, "bytes": 100, "kind": "inert"},
        {"id": "resource:b", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert"},
    ],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 17: Identical copies are harmless
test17_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "required"}
        ],
    },
    "available": [
        {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert"},
        {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert"},
    ],
    "supportedProfiles": [],
}
test17_out = {
    "ready": True,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 18: No pins supplied - kind not demanded
test18_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "executable", "need": "required"}
        ],
    },
    "available": [
        {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100}
    ],
    "supportedProfiles": [],
}
test18_out = {
    "ready": True,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 19: Runtime check only when supportedRuntimes supplied
test19_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "executable", "class": "application-code", "revision": "1"},
        "artifacts": [],
        "dependencies": [],
        "runtime": {"engine": "python", "version": "3.11"},
    },
    "available": [],
    "supportedProfiles": [],
    "supportedRuntimes": None,
}
test19_out = {
    "ready": True,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 20: Multiple unsupported profiles sorted
test20_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [],
        "requires": [
            {"profile": "provisional/cap/b", "version": "1", "need": "required"},
            {"profile": "provisional/cap/a", "version": "2", "need": "required"},
            {"profile": "provisional/cap/a", "version": "1", "need": "required"},
        ],
    },
    "available": [],
    "supportedProfiles": [],
}
test20_out = {
    "ready": False,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [
        {"profile": "provisional/cap/a", "version": "1"},
        {"profile": "provisional/cap/a", "version": "2"},
        {"profile": "provisional/cap/b", "version": "1"},
    ],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 21: Empty pinnedExecutables list (supplied) - triggers pin checks
test21_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "executable", "need": "required"}
        ],
    },
    "available": [
        {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "executable"}
    ],
    "supportedProfiles": [],
    "pinnedExecutables": [],
}
test21_out = {
    "ready": False,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [{"id": "resource:dep1", "revision": "1", "sha256": "a" * 64}],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 22: Empty supportedRuntimes list (supplied) - triggers runtime check
test22_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "executable", "class": "application-code", "revision": "1"},
        "artifacts": [],
        "dependencies": [],
        "runtime": {"engine": "python", "version": "3.11"},
    },
    "available": [],
    "supportedProfiles": [],
    "supportedRuntimes": [],
}
test22_out = {
    "ready": False,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": {"engine": "python", "version": "3.11"},
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 23: pinnedExecutables null - no pin checks
test23_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "executable", "need": "required"}
        ],
    },
    "available": [
        {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "executable"}
    ],
    "supportedProfiles": [],
    "pinnedExecutables": None,
}
test23_out = {
    "ready": True,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 24: supportedRuntimes null - no runtime check
test24_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "executable", "class": "application-code", "revision": "1"},
        "artifacts": [],
        "dependencies": [],
        "runtime": {"engine": "python", "version": "3.11"},
    },
    "available": [],
    "supportedProfiles": [],
    "supportedRuntimes": None,
}
test24_out = {
    "ready": True,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 25: kindUnconfirmed only when pins supplied and held entry has no kind
test25_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "required"}
        ],
    },
    "available": [
        {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100}
    ],
    "supportedProfiles": [],
    "pinnedExecutables": ["x" * 64],
}
test25_out = {
    "ready": False,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [{"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "expected": "inert"}],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 26: kindUnconfirmed not triggered when held entry has kind (even if pins supplied)
test26_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "required"}
        ],
    },
    "available": [
        {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert"}
    ],
    "supportedProfiles": [],
    "pinnedExecutables": ["x" * 64],
}
test26_out = {
    "ready": True,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 27: kindMismatch when held entry has different kind (pins supplied)
test27_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "required"}
        ],
    },
    "available": [
        {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "executable"}
    ],
    "supportedProfiles": [],
    "pinnedExecutables": ["x" * 64],
}
test27_out = {
    "ready": False,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [{"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "expected": "inert", "found": "executable"}],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 28: sizeMismatch before kindMismatch (order of checks)
test28_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "required"}
        ],
    },
    "available": [
        {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 200, "kind": "executable"}
    ],
    "supportedProfiles": [],
    "pinnedExecutables": ["x" * 64],
}
test28_out = {
    "ready": False,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [{"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "expected": 100, "found": 200}],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 29: mismatched before sizeMismatch (order of checks)
test29_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "inert", "need": "required"}
        ],
    },
    "available": [
        {"id": "resource:dep1", "revision": "1", "sha256": "b" * 64, "bytes": 200, "kind": "executable"}
    ],
    "supportedProfiles": [],
    "pinnedExecutables": ["x" * 64],
}
test29_out = {
    "ready": False,
    "missing": [],
    "mismatched": [{"id": "resource:dep1", "revision": "1", "expected": "a" * 64, "found": "b" * 64}],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}

# Test 30: optional executable dependency not pinned -> unpinned
test30_in = {
    "doc": {
        "format": "cosmoshot/resource-profile/0",
        "resource": {"id": "resource:test", "kind": "inert", "class": "authored-data", "revision": "1"},
        "artifacts": [],
        "dependencies": [
            {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "executable", "need": "optional"}
        ],
    },
    "available": [
        {"id": "resource:dep1", "revision": "1", "sha256": "a" * 64, "bytes": 100, "kind": "executable"}
    ],
    "supportedProfiles": [],
    "pinnedExecutables": ["b" * 64],
}
test30_out = {
    "ready": False,
    "missing": [],
    "mismatched": [],
    "sizeMismatch": [],
    "kindMismatch": [],
    "kindUnconfirmed": [],
    "unpinned": [{"id": "resource:dep1", "revision": "1", "sha256": "a" * 64}],
    "unsupportedRequired": [],
    "unsupportedRuntime": None,
    "optionalMissing": [],
    "unavailableRemote": [],
    "unsupportedOptional": [],
}


def main():
    tests = [
        ("missing_required", test1_in, test1_out),
        ("mismatched_digest", test2_in, test2_out),
        ("size_mismatch", test3_in, test3_out),
        ("kind_mismatch", test4_in, test4_out),
        ("kind_unconfirmed_with_pins", test5_in, test5_out),
        ("unpinned_executable_dependency", test6_in, test6_out),
        ("unpinned_own_executable_artifact", test7_in, test7_out),
        ("unsupported_required_profile", test8_in, test8_out),
        ("unsupported_optional_profile", test9_in, test9_out),
        ("unsupported_runtime", test10_in, test10_out),
        ("optional_missing", test11_in, test11_out),
        ("unavailable_remote", test12_in, test12_out),
        ("bad_copy_hiding_bad_first", test13_in, test13_out),
        ("bad_copy_hiding_good_first", test14_in, test14_out),
        ("role_differentiation", test15_in, test15_out),
        ("sorting", test16_in, test16_out),
        ("identical_copies_harmless", test17_in, test17_out),
        ("no_pins_kind_not_demanded", test18_in, test18_out),
        ("runtime_check_only_when_supplied", test19_in, test19_out),
        ("multiple_unsupported_sorted", test20_in, test20_out),
        ("empty_pinned_executables_triggers_checks", test21_in, test21_out),
        ("empty_supported_runtimes_triggers_check", test22_in, test22_out),
        ("pinned_executables_null_no_checks", test23_in, test23_out),
        ("supported_runtimes_null_no_check", test24_in, test24_out),
        ("kind_unconfirmed_when_pins_and_no_kind", test25_in, test25_out),
        ("kind_unconfirmed_not_when_held_has_kind", test26_in, test26_out),
        ("kind_mismatch_when_pins_and_held_diff_kind", test27_in, test27_out),
        ("size_mismatch_before_kind_mismatch", test28_in, test28_out),
        ("mismatched_before_size_mismatch", test29_in, test29_out),
        ("optional_executable_not_pinned_unpinned", test30_in, test30_out),
    ]

    all_pass = True
    for name, inp, exp in tests:
        actual = run_test(name, inp)
        if not assert_equal(name, actual, exp):
            all_pass = False

    if all_pass:
        print("\nAll tests passed!")
    else:
        print("\nSome tests failed!")
        sys.exit(1)


if __name__ == "__main__":
    main()