"""Persist one driver's reservation and its exact original before forwarding."""

import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import tempfile


def valid_id(value):
    return isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{8,80}", value)


def transact(root, window, action, driver=None, original=None):
    root.mkdir(mode=0o700, exist_ok=True)
    metadata = root.stat()
    if root.is_symlink() or metadata.st_uid != os.geteuid() or metadata.st_mode & 0o077:
        raise ValueError("unprotected state directory")

    path = root / f"{window}.json"
    with (root / f"{window}.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        record = None
        if path.exists():
            record = json.loads(path.read_text())
            if (set(record) != {"window", "driver", "original"} or record["window"] != window
                    or not valid_id(record["driver"])
                    or (record["original"] is not None and not valid_id(record["original"]))):
                raise ValueError("invalid existing receipt")
        if action == "reserve" and record is None:
            record = {"window": window, "driver": driver, "original": None}
        elif (action == "dispatch" and record is not None
              and record["driver"] == driver and record["original"] is None):
            record["original"] = original
        else:
            return {"allowed": False, "reserved": record is not None,
                    "original": record["original"] if record else None}

        temporary = None
        try:
            with tempfile.NamedTemporaryFile(dir=root, prefix=f".{window}.", delete=False) as output:
                temporary = Path(output.name)
                output.write(json.dumps(record).encode())
                output.flush()
                os.fsync(output.fileno())
            os.replace(temporary, path)
            descriptor = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(descriptor)
            finally:
                os.close(descriptor)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
        return {"allowed": True, "reserved": True, "original": record["original"]}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("window")
    parser.add_argument("action", choices=["read", "reserve", "dispatch"])
    parser.add_argument("driver", nargs="?")
    parser.add_argument("original", nargs="?")
    args = parser.parse_args()
    if not re.fullmatch(r"[1-9][0-9]{12}", args.window):
        parser.error("expected an absolute window cutoff in epoch milliseconds")
    if ((args.action != "read" and not valid_id(args.driver))
            or (args.action == "dispatch" and not valid_id(args.original))):
        parser.error("invalid driver or original ID")
    try:
        print(json.dumps(transact(args.root, args.window, args.action, args.driver, args.original)),
              flush=True)
    except (OSError, ValueError, TypeError, KeyError):
        parser.exit(1, "witness permit unavailable\n")


if __name__ == "__main__":
    main()
