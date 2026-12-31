"""Check a privately reviewed mainnet profile. Never launch services or publish data."""

import hashlib
import json
import sys
from pathlib import Path
from subprocess import SubprocessError

from policy import Limits, Refused, check_layout, inspect_profile, read_private, require
from runtime import observe_source


def verify_review(config, approved):
    fingerprint = hashlib.sha256(read_private(config, 65536)).hexdigest()
    require(fingerprint == approved["configSha256"], "different reviewed profile")
    require(approved["network"] == "mainnet", "reviewed network")
    return Limits(approved["minimum"], approved["initial"], approved["maximum"])


def check_binary(binary, digest):
    require(
        binary.is_absolute()
        and binary.resolve(strict=True) == binary
        and binary.is_file()
        and not binary.stat().st_mode & 0o022,
        "binary path",
    )
    with binary.open("rb") as stream:
        require(
            hashlib.file_digest(stream, "sha256").hexdigest() == digest, "binary digest"
        )


def inspect(approval, pids):
    config = Path(approval["config"])
    export = Path(approval["export"])
    limits = verify_review(config, approval)
    binaries = []
    for key in ("pool", "core"):
        binary = Path(approval[key]["path"])
        check_binary(binary, approval[key]["sha256"])
        binaries.append(binary)
    if not pids:
        candidate = inspect_profile(config, export, "mainnet", limits, {})
        check_layout(candidate.paths, config.parent, fresh=True)
        require(set(config.parent.iterdir()) == {config}, "pre-existing state")
        return "profile"
    require(
        len(pids) == 2 and all(pid.isdecimal() and int(pid) > 0 for pid in pids),
        "process arguments",
    )
    observe_source(
        int(pids[0]), int(pids[1]), *binaries, config, export, "mainnet", limits
    )
    verify_review(config, approval)
    return "closed-runtime"


def main():
    try:
        _, review, *pids = sys.argv
        approval = json.loads(read_private(Path(review), 16384))
        phase = inspect(approval, pids)
    except Refused as error:
        sys.exit("Private source refused at " + str(error))
    except (KeyError, OSError, RuntimeError, SubprocessError, TypeError, ValueError):
        sys.exit(
            "Private source could not be verified. Check protected inputs and process access."
        )
    print(json.dumps({"network": "mainnet", "verified": phase, "activation": False}))


if __name__ == "__main__":
    main()
