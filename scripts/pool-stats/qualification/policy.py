"""Admission checks for the private, pre-admission qualification window.

A successful inspection covers one candidate. No function starts a live pool.
"""

import hashlib
import json
import os
import re
import stat
import tomllib
from dataclasses import dataclass
from pathlib import Path

SERVICE_BPS = 210


class Refused(ValueError):
    """The label is safe to report. Never include private input values."""


def require(ok, label):
    if not ok:
        raise Refused(label)


@dataclass(frozen=True)
class Limits:
    minimum: int
    initial: int
    maximum: int


@dataclass(frozen=True)
class Candidate:
    network: str
    limits: Limits
    stratum: int
    api: int
    rpc: int
    zmq: int
    maybe_peer: int | None
    paths: tuple[Path, ...]


def read_private(file, size):
    require(file.is_absolute() and file.resolve(strict=True) == file, "file identity")
    with os.fdopen(
        os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb"
    ) as stream:
        info = os.fstat(stream.fileno())
        require(
            stat.S_ISREG(info.st_mode)
            and info.st_nlink == 1
            and info.st_uid == os.getuid()
            and not info.st_mode & 0o077,
            "file permissions",
        )
        content = stream.read(size + 1)
        require(0 < len(content) <= size, "file size")
        return content


def unique_fields(pairs):
    require(len(dict(pairs)) == len(pairs), "duplicate input field")
    return dict(pairs)


def private_json(file):
    return json.loads(read_private(file, 16384), object_pairs_hook=unique_fields)


def reviewed_config(config, approved):
    contents = read_private(config, 65536)
    fingerprint = hashlib.sha256(contents).hexdigest()
    require(fingerprint == approved["configSha256"], "different reviewed profile")
    require(approved["network"] == "mainnet", "reviewed network")
    return contents


def local_port(address, scheme):
    matched = re.fullmatch(
        scheme + r"://127\.0\.0\.1:([0-9]+)" + ("/?" if scheme == "http" else ""),
        address,
    )
    require(matched, "nonlocal Core endpoint")
    return int(matched[1])


def check_payout(pool):
    """Require the ordinary solo v1 settings before resolving destinations."""
    require(pool["mode"] == "hydrapool" and pool["solo_split"] is True, "solo mode")
    require(
        not {"donation", "donation_address", "miner_address"} & pool.keys(),
        "additional payout settings",
    )
    require(type(pool["fee"]) is int and pool["fee"] == SERVICE_BPS, "payout split")
    require(
        pool["bootstrap_address"] == pool["solo_address"]
        and pool["fee_address"] != pool["solo_address"]
        and all(
            type(address) is str
            and address.strip()
            and not address.startswith("REQUIRED_")
            for address in (pool["fee_address"], pool["solo_address"])
        ),
        "payout configuration",
    )


def inspect_profile(config, export, network, expected, env):
    """Check the effective profile. Do not infer isolation from the export label."""
    return parse_profile(read_private(config, 65536), export, network, expected, env)


def parse_profile(contents, export, network, expected, env):
    """Apply the same policy to a local draft and an installed configuration."""
    require(network in ("mainnet", "regtest"), "network")
    cfg = tomllib.loads(contents.decode())
    pool, api = cfg["stratum"], cfg["api"]
    require(pool["network"] == ("main" if network == "mainnet" else "regtest"), "chain")
    require(
        pool["regtest_scaled_difficulty"] is False
        and pool["ignore_difficulty"] is False
        and type(pool.get("difficulty_multiplier", 1)) in (int, float)
        and pool.get("difficulty_multiplier", 1) == 1.0,
        "difficulty bypass",
    )
    require(pool.get("require_job_admission", False) is False, "Gate admission")
    check_payout(pool)
    require(pool["hostname"] == api["hostname"] == "127.0.0.1", "listener bind")
    require(cfg["network"]["dial_peers"] == [], "unexpected peers")
    listen = cfg["network"]["listen_address"]
    maybe_peer = None
    if listen != "":
        match = re.fullmatch(r"/ip4/127[.]0[.]0[.]1/tcp/([0-9]+)", listen)
        require(network == "regtest" and match, "unexpected peer listener")
        maybe_peer = int(match[1])
    allowed = {"P2POOL_BITCOINRPC__USERNAME", "P2POOL_BITCOINRPC__PASSWORD"}
    maximum = pool["maximum_difficulty"]
    override = "P2POOL_STRATUM__MAXIMUM_DIFFICULTY"
    if network == "regtest" and override in env:
        # The pinned P1 variable fixture exercises an intentional lower maximum.
        require(
            env[override] == "8192" and maximum == 16384, "unexpected fixture override"
        )
        maximum = 8192
        allowed.add(override)
    for key in env:
        if key.upper().startswith(("BWG_", "HYDRAPOOL_CONFIG", "P2POOL")):
            require(key in allowed, "runtime override")
    limits = Limits(pool["minimum_difficulty"], pool["start_difficulty"], maximum)
    require(
        all(type(x) is int for x in (limits.minimum, limits.initial, limits.maximum))
        and 0 < limits.minimum <= limits.initial <= limits.maximum < 2**64
        and limits == expected,
        "difficulty limits",
    )
    rpc = local_port(cfg["bitcoinrpc"]["url"], "http")
    zmq = local_port(pool["zmqpubhashblock"], "tcp")
    ports = (pool["port"], api["port"], rpc, zmq)
    bound = ports if maybe_peer is None else (*ports, maybe_peer)
    require(
        len(set(bound)) == len(bound)
        and all(type(p) is int and 1024 <= p < 65536 for p in bound),
        "port collision",
    )
    if network == "mainnet":
        require(
            not {"username", "password"} & cfg["bitcoinrpc"].keys(),
            "embedded RPC credentials",
        )
        # This controls the P2Pool share chain, not Bitcoin Core IBD. A
        # private solo instance has no share-chain peers to sync from.
        require(pool["wait_for_chain_sync"] is False, "share chain wait")
        require(rpc == 8332 and zmq == 28332, "mainnet endpoints")
        # The pinned network config defaults to DNS seeds even with no dial peers.
        require(
            cfg["network"].get("dns_seed") is False
            and "external_address" not in cfg["network"],
            "peer discovery",
        )
        require(
            not set(ports).intersection({3333, 3334, 3336, 3337}),
            "shared staging ports",
        )
    paths = (Path(cfg["store"]["path"]), Path(cfg["logging"]["stats_dir"]), export)
    return Candidate(network, limits, *ports, maybe_peer, paths)


def check_layout(paths, root, fresh):
    """Use a private parent and independent direct children on the same filesystem."""
    require(root.is_absolute() and root.resolve(strict=True) == root, "state root")
    base = root.stat()
    require(
        stat.S_ISDIR(base.st_mode)
        and base.st_uid == os.getuid()
        and stat.S_IMODE(base.st_mode) == 0o700,
        "private root",
    )
    require(len(set(paths)) == 3, "shared state")
    seen = set()
    for path in paths:
        require(
            path.parent == root and path.resolve() == path and not path.is_symlink(),
            "state alias",
        )
        if fresh:
            require(not path.exists(), "existing or restored state")
            continue
        info = path.stat()
        require(
            stat.S_ISDIR(info.st_mode)
            and info.st_uid == os.getuid()
            and not info.st_mode & 0o077
            and info.st_dev == base.st_dev
            and info.st_ino not in seen,
            "state identity",
        )
        seen.add(info.st_ino)


def check_export(source, candidate, now):
    limits = candidate.limits
    profile = {
        "version": 1,
        "network": candidate.network,
        "profile": "ordinary-solo",
        "minimum": str(limits.minimum),
        "initial": str(limits.initial),
        "maximum": str(limits.maximum),
    }
    require(
        set(source)
        == profile.keys()
        | {
            "instance",
            "started",
            "time",
            "lastShare",
            "accepted",
            "difficulty",
            "best",
        },
        "export fields",
    )
    require(
        all(source[k] == v for k, v in profile.items())
        and type(source["version"]) is int,
        "effective profile",
    )
    require(re.fullmatch("[0-9a-f]{32}", source["instance"]), "instance")
    require(
        all(type(source[k]) is int for k in ("time", "started", "lastShare"))
        and 0 < source["started"] <= source["time"]
        and -1000 <= now - source["time"] < 35000,
        "export freshness",
    )
    # A clean, pre-admission process must not inherit previously credited work.
    require(
        all(source[k] == "0" for k in ("accepted", "difficulty", "best"))
        and source["lastShare"] == 0,
        "nonempty baseline",
    )


def check_pair(first, second):
    """An on-disk snapshot alone cannot demonstrate active collection."""
    require(
        first["instance"] == second["instance"]
        and first["started"] == second["started"],
        "source restart",
    )
    require(10000 <= second["time"] - first["time"] <= 20000, "source cadence")
