"""Review private Degen Pool v1 destinations and an optional captured coinbase."""

import json
import re
import subprocess
import sys
import tomllib
from decimal import Decimal
from pathlib import Path

from policy import (
    SERVICE_BPS,
    Refused,
    check_payout,
    private_json,
    read_private,
    require,
    reviewed_config,
)


def decode(archive, addresses, maybe_coinbase):
    """Send values only over stdin. Mount no wallet, candidate or review files."""
    here = Path(__file__).resolve().parent
    require(archive.is_file() and "," not in str(archive), "Core archive")
    mounts = {
        archive.resolve(): "/core.tar.gz",
        here / "payout-core": "/payout-core",
        here.parent / "sync/bitcoin.conf": "/bitcoin.conf",
    }
    methods = ["validateaddress"] * len(addresses)
    values = list(addresses)
    if maybe_coinbase is not None:
        methods.append("decoderawtransaction")
        values.append(maybe_coinbase)
    command = [
        "docker",
        "--host=unix:///var/run/docker.sock",
        "run",
        "--rm",
        "-i",
        "--pull=never",
        "--platform=linux/amd64",
        "--network=none",
        "--read-only",
        "--log-driver=none",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--user=65534:65534",
        "--tmpfs=/tmp:rw,exec,nosuid,nodev,size=512m",
    ]
    for source, target in mounts.items():
        command.extend(["--mount", f"type=bind,src={source},dst={target},readonly"])
    command.extend(["ubuntu:noble", "bash", "/payout-core", *methods])
    result = subprocess.run(
        command,
        check=False,
        input="".join(v + "\n" for v in values),
        capture_output=True,
        text=True,
        timeout=60,
    )
    require(result.returncode == 0, "offline Core invocation or decode")
    decoded = json.loads(result.stdout, parse_float=Decimal)
    require(type(decoded) is list and len(decoded) == len(values), "Core response")
    return decoded


def check_outputs(transaction, miner, service, reward):
    """Compare Core's decoded transaction to an independently supplied reward."""
    inputs = transaction["vin"]
    require(len(inputs) == 1 and "coinbase" in inputs[0], "coinbase input")
    outputs = transaction["vout"]
    require(len(outputs) in (4, 5), "output count")
    fee = reward * SERVICE_BPS // 10000
    require(fee > 0, "zero service amount")
    for output, script, sats in (
        (outputs[0], miner, reward - fee),
        (outputs[1], service, fee),
    ):
        require(output["scriptPubKey"]["hex"] == script, "payout script")
        require(output["value"] * 100000000 == sats, "payout amount")
    for output in outputs[2:]:
        require(
            output["value"] == 0 and output["scriptPubKey"]["hex"].startswith("6a"),
            "unexpected output",
        )


def review(archive, manifest, destinations, maybe_job=None):
    """Match the exact reviewed TOML to independently supplied wallet records."""
    approval = private_json(manifest)
    contents = reviewed_config(Path(approval["config"]), approval)
    pool = tomllib.loads(contents.decode())["stratum"]
    require(pool["network"] == "main", "mainnet")
    check_payout(pool)
    expected = private_json(destinations)
    roles = ["fee_address", "bootstrap_address"]
    fields = {"policy", *roles}
    maybe_hex = None
    if maybe_job is not None:
        roles.append("miner_address")
        fields.update({"miner_address", "rewardSats"})
        maybe_hex = read_private(maybe_job, 524288).decode("ascii").removesuffix("\n")
        require(
            len(maybe_hex) % 2 == 0 and re.fullmatch(r"[0-9a-fA-F]+", maybe_hex),
            "transaction encoding",
        )
        reward = expected["rewardSats"]
        require(type(reward) is int and 0 < reward <= 21000000 * 100000000, "reward")
    require(
        set(expected) == fields and expected["policy"] == "degen-pool-v1",
        "policy record",
    )
    require(
        pool["fee_address"] == expected["fee_address"]
        and pool["bootstrap_address"] == expected["bootstrap_address"],
        "destination mismatch",
    )
    addresses = [expected[k] for k in roles]
    require(
        all(
            isinstance(v, str) and re.fullmatch("[A-Za-z0-9]{14,90}", v)
            for v in addresses
        ),
        "address format",
    )
    decoded = decode(archive, addresses, maybe_hex)
    scripts = {}
    for role, item in zip(roles, decoded):
        require(item["isvalid"] is True, "invalid mainnet " + role)
        scripts[role] = item["scriptPubKey"]
    require(len(set(scripts.values())) == len(roles), "duplicate output script")
    if maybe_job is not None:
        check_outputs(
            decoded[-1], scripts["miner_address"], scripts["fee_address"], reward
        )
        return "coinbase-payouts"
    return "destinations"


def main():
    if len(sys.argv) not in (4, 5):
        sys.exit(
            "Usage: review_payout.py CORE_ARCHIVE REVIEW_JSON DESTINATIONS_JSON [COINBASE_HEX_FILE]"
        )
    try:
        stage = review(*(Path(v) for v in sys.argv[1:]))
    except Refused as error:
        sys.exit("Private payout refused at " + str(error))
    except (
        KeyError,
        OSError,
        RuntimeError,
        subprocess.SubprocessError,
        TypeError,
        ValueError,
    ):
        sys.exit("Cannot verify protected payout inputs or offline Core.")
    print(
        json.dumps({"policy": "degen-pool-v1", "verified": stage, "activation": False})
    )


if __name__ == "__main__":
    main()
