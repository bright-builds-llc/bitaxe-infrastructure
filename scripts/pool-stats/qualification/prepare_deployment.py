"""Render disabled, private deployment candidates without contacting a host."""

import hashlib
import json
import os
import re
import stat
import sys
from pathlib import Path
from string import Template

from policy import SERVICE_BPS, Limits, Refused, parse_profile, private_json, require

HERE = Path(__file__).resolve().parent
ZMQ = "zmqpubhashblock=tcp://127.0.0.1:28332"
NUMERIC = {"minimum", "initial", "maximum", "stratumPort", "apiPort"}


def render(plan):
    """Only accept literal parameters, never raw settings or environment overrides."""
    require(
        type(plan) is dict
        and set(plan)
        == NUMERIC | {"root", "fee_address", "bootstrap_address", "policy"},
        "candidate fields",
    )
    require(plan["policy"] == "degen-pool-v1", "reward policy")
    require(all(type(plan[k]) is int for k in NUMERIC), "numeric settings")
    require(
        re.fullmatch(r"/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+", plan["root"]),
        "target state path",
    )
    for role in ("fee_address", "bootstrap_address"):
        require(re.fullmatch(r"[A-Za-z0-9]{14,90}", plan[role]), "address format")
    template = Template((HERE / "closed.toml.template").read_text())
    return template.substitute(plan, basis_points=SERVICE_BPS).encode()


def write_private(file, data):
    with os.fdopen(
        os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb"
    ) as stream:
        stream.write(data)


def node_config():
    """Use the isolated node profile for both rendering and installation."""
    return (HERE.parent / "sync/bitcoin.conf").read_bytes() + f"\n{ZMQ}\n".encode()


def prepare(plan_file, output):
    """Build a fresh local draft. The manifest records integrity, never approval."""
    parent = output.parent
    require(
        output.is_absolute()
        and parent.resolve(strict=True) == parent
        and output.name not in ("", ".", ".."),
        "output location",
    )
    info = parent.stat()
    require(
        info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o700,
        "private output parent",
    )
    for file in (plan_file, output):
        require(not any((p / ".git").exists() for p in file.parents), "repository path")
    plan = private_json(plan_file)
    pool = render(plan)
    core = node_config()
    limits = Limits(plan["minimum"], plan["initial"], plan["maximum"])
    root = Path(plan["root"])
    candidate = parse_profile(pool, root / "export", "mainnet", limits, {})
    require(
        candidate.paths == (root / "store", root / "metrics", root / "export"),
        "target layout",
    )
    files = {"pool.toml.disabled": pool, "bitcoin.conf.disabled": core}
    checksums = {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}
    # Reserve the name exclusively. A failed write leaves no valid completion record.
    output.mkdir(mode=0o700)
    for name, data in files.items():
        write_private(output / name, data)
    write_private(
        output / "candidate.json",
        json.dumps(
            {
                "activation": False,
                "reviewed": False,
                "sha256": checksums,
            },
            sort_keys=True,
        ).encode()
        + b"\n",
    )


def main():
    if len(sys.argv) != 3:
        sys.exit("Usage: prepare_deployment.py PRIVATE_PLAN_JSON NEW_DIRECTORY")
    try:
        prepare(Path(sys.argv[1]), Path(sys.argv[2]))
    except Refused as error:
        sys.exit("Deployment draft refused at " + str(error))
    except FileExistsError:
        sys.exit("Use a fresh destination for each deployment draft.")
    except (KeyError, OSError, RuntimeError, TypeError, ValueError):
        sys.exit(
            "Cannot prepare private deployment draft. Check inputs and permissions."
        )
    print(
        json.dumps(
            {"prepared": "disabled-configs", "reviewed": False, "activation": False}
        )
    )


if __name__ == "__main__":
    main()
