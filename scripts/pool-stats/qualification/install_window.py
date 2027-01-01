"""Install closed configuration files only. No AWS, systemd or process calls."""

import hashlib
import json
import os
import stat
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

from inspect_source import check_binary, inspect
from policy import Limits, Refused, parse_profile, private_json, read_private, require
from prepare_deployment import node_config, write_private

POOL = "pool.toml.disabled"
CORE = "bitcoin.conf.disabled"
TIMER = "degen-private-stop.timer.disabled"
MAX_SECONDS = 72 * 3600


def digest(data):
    return hashlib.sha256(data).hexdigest()


def private_directory(directory):
    require(
        directory.is_absolute() and directory.resolve(strict=True) == directory,
        "directory identity",
    )
    info = directory.stat()
    require(
        stat.S_ISDIR(info.st_mode)
        and stat.S_IMODE(info.st_mode) == 0o700
        and info.st_uid == os.getuid(),
        "directory permissions",
    )
    require(
        not any((p / ".git").exists() for p in (directory, *directory.parents)),
        "repository path",
    )


def check_window(review, now, *, starting):
    start, stop = review["startAt"], review["stopAt"]
    require(
        type(start) is int
        and type(stop) is int
        and 0 < stop - start <= MAX_SECONDS
        and now < stop,
        "invalid or expired window",
    )
    if starting:
        require(start <= now, "window not open")


def deadline_timer(stop):
    """Return an inert one-shot host timer. Only a future privileged handoff can arm it."""
    calendar = datetime.fromtimestamp(stop, UTC).strftime("%Y-%m-%d %H:%M:%S UTC")
    return (
        "[Unit]\nDescription=End the approved private qualification window\n"
        f"[Timer]\nOnCalendar={calendar}\nAccuracySec=1s\nRandomizedDelaySec=0\n"
        "Unit=poweroff.target\n"
    ).encode()


def receipt(review):
    # Bind the exact operator decisions including both binaries and UTC endpoints.
    return (
        digest(json.dumps(review, sort_keys=True, allow_nan=False).encode()) + "\n"
    ).encode()


def location(review):
    config = Path(review["config"])
    target = config.parent.parent
    require(
        config == target / "state/pool.toml"
        and Path(review["export"]) == target / "state/export"
        and target.name not in ("", ".", ".."),
        "release layout",
    )
    private_directory(target.parent)
    return target


def validate_draft(draft, review):
    private_directory(draft)
    require(
        {p.name for p in draft.iterdir()} == {POOL, CORE, "candidate.json"},
        "draft contents",
    )
    pool = read_private(draft / POOL, 65536)
    core = read_private(draft / CORE, 4096)
    expected = {POOL: review["configSha256"], CORE: review["coreConfigSha256"]}
    metadata = private_json(draft / "candidate.json")
    require(
        type(metadata) is dict
        and set(metadata) == {"activation", "reviewed", "sha256"}
        and metadata["sha256"] == expected
        and metadata["activation"] is False
        and metadata["reviewed"] is False,
        "draft manifest",
    )
    require(
        digest(pool) == expected[POOL]
        and digest(core) == expected[CORE]
        and core == node_config(),
        "draft integrity",
    )
    require(
        review["network"] == "mainnet" and review["policy"] == "degen-pool-v1",
        "review policy",
    )
    require(
        all(type(review[k]) is int for k in ("minimum", "initial", "maximum")),
        "review limits",
    )
    limits = Limits(review["minimum"], review["initial"], review["maximum"])
    candidate = parse_profile(pool, Path(review["export"]), "mainnet", limits, {})
    state = Path(review["config"]).parent
    require(
        candidate.paths == (state / "store", state / "metrics", state / "export"),
        "state layout",
    )
    for key in ("core", "pool"):
        binary = Path(review[key]["path"])
        check_binary(binary, review[key]["sha256"])
        require(os.access(binary, os.X_OK), "executable permission")
    require(
        not Path(review["core"]["path"]).samefile(review["pool"]["path"]),
        "shared executable",
    )
    return pool, core


def install(draft, review):
    """Reserve a new installation. Only a complete, checked release receives a receipt."""
    target = location(review)
    check_window(review, time.time(), starting=False)
    pool, core = validate_draft(draft, review)
    timer = deadline_timer(review["stopAt"])
    target.mkdir(mode=0o700)
    (target / "state").mkdir(mode=0o700)
    write_private(target / "state/pool.toml", pool)
    write_private(target / "bitcoin.conf", core)
    write_private(target / TIMER, timer)
    inspect(review, [])
    check_window(review, time.time(), starting=False)
    write_private(target / "installed", receipt(review))


def match_release(target, review):
    private_directory(target)
    require(
        read_private(target / "installed", 128) == receipt(review), "review changed"
    )


def retire(target):
    """Permanently disqualify an installation without deleting any data."""
    try:
        write_private(target / "retired", b"retired\n")
    except FileExistsError:
        require(
            read_private(target / "retired", 64) == b"retired\n", "retirement record"
        )


def ready(review):
    """Check installed files and a fresh state before a single offline rehearsal."""
    target = location(review)
    match_release(target, review)
    check_window(review, time.time(), starting=True)
    require(
        {p.name for p in target.iterdir()}
        == {"state", "bitcoin.conf", TIMER, "installed"},
        "used or incomplete release",
    )
    core = read_private(target / "bitcoin.conf", 4096)
    require(
        core == node_config() and digest(core) == review["coreConfigSha256"],
        "installed node profile",
    )
    require(
        read_private(target / TIMER, 4096) == deadline_timer(review["stopAt"]),
        "deadline drift",
    )
    inspect(review, [])
    require(
        all(os.access(review[k]["path"], os.X_OK) for k in ("core", "pool")),
        "executable permission",
    )
    check_window(review, time.time(), starting=True)
    return target


def main():
    try:
        _, action, file, *extra = sys.argv
        review = private_json(Path(file))
        if action == "install" and len(extra) == 1:
            install(Path(extra[0]), review)
        elif action == "check" and not extra:
            ready(review)
        elif action == "retire" and not extra:
            target = location(review)
            match_release(target, review)
            retire(target)
        else:
            raise Refused("usage")
    except Refused as error:
        sys.exit("Private installation refused at " + str(error))
    except (OSError, OverflowError, KeyError, ValueError, TypeError, RuntimeError):
        sys.exit(
            "Private installation failed. Check inputs, release layout and permissions."
        )
    print(json.dumps({"action": action, "activation": False}))


if __name__ == "__main__":
    main()
