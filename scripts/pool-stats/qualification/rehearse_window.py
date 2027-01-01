"""Exercise the installer and deadline with a disposable, walletless Core at genesis."""

import hashlib
import json
import os
import platform
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from install_window import install, ready, retire
from policy import Refused, require
from test_window import fixture
from window_guard import supervise

ARCHIVES = {
    "aarch64": "dcf1873f2208ba4f962f3398d47e154c39c0084be8f4553e05c940d0ace3d004",
    "x86_64": "b80d9c3e04da78fb6f0569685673418cf686fadba9042d926d13fb87ff503f9e",
}
BIN = Path("/tmp/bitcoin-31.1/bin")


def setup():
    require(os.getuid() != 0 and Path.cwd() == Path("/tmp"), "isolated runtime")

    def ip(*args):
        return json.loads(subprocess.check_output(["ip", "-j", *args], timeout=3))

    active = [link["ifname"] for link in ip("link") if "UP" in link["flags"]]
    require(active == ["lo"], "nonlocal interface")
    require(ip("route") == [] and ip("-6", "route") == [], "unexpected route")
    archive = Path("/verified/core.tar.gz")
    with archive.open("rb") as stream:
        require(
            hashlib.file_digest(stream, "sha256").hexdigest()
            == ARCHIVES[platform.machine()],
            "Core archive",
        )
    subprocess.run(
        [
            "tar",
            "xzf",
            archive,
            "bitcoin-31.1/bin/bitcoind",
            "bitcoin-31.1/bin/bitcoin-cli",
        ],
        check=True,
    )


def exercise(base, rollback):
    draft, release, review = fixture(
        base, BIN / "bitcoind", Path("/verified/hydrapool"), 30 if rollback else 8
    )
    install(draft, review)
    state = base / "genesis"
    state.mkdir(mode=0o700)
    args = [f"-datadir={state}", f"-conf={release}/bitcoin.conf"]
    started = []

    def launch(target):
        require(target == release, "release identity")
        child = subprocess.Popen(
            [BIN / "bitcoind", *args, "-nosettings", "-printtoconsole=0"],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        started.append(child)
        return child

    def health(child, left):
        if not (state / ".cookie").is_file():
            return False
        end = time.monotonic() + min(2, left)

        def rpc(method):
            output = subprocess.check_output(
                [BIN / "bitcoin-cli", *args, "-rpcwait", "-rpcwaittimeout=2", method],
                timeout=max(0.01, end - time.monotonic()),
                stderr=subprocess.DEVNULL,
            )
            return json.loads(output)

        chain = rpc("getblockchaininfo")
        network = rpc("getnetworkinfo")
        feeds = rpc("getzmqnotifications")
        require(
            chain["chain"] == "main" and chain["blocks"] == 0 and chain["pruned"],
            "private genesis",
        )
        require(
            network["networkactive"] is False and network["connections"] == 0,
            "network isolation",
        )
        require(
            [(f["type"], f["address"]) for f in feeds]
            == [("pubhashblock", "tcp://127.0.0.1:28332")],
            "block notification",
        )
        if rollback:
            retire(target=release)
        return True

    reason = supervise(review, launch, health)
    require(reason == ("rollback" if rollback else "deadline"), "exit reason")
    require(len(started) == 1 and started[0].returncode == 0, "clean Core stop")
    require(
        (state / "chainstate/CURRENT").is_file() and (release / "retired").is_file(),
        "preservation",
    )
    try:
        ready(review)
    except Refused:
        pass
    else:
        raise Refused("retired release was eligible")
    delta = round(time.time() - review["stopAt"], 2)
    require(delta < 0 if rollback else 0 <= delta < 5, "stop timing")
    print(
        json.dumps(
            {
                "reason": reason,
                "secondsFromDeadline": delta,
                "coreStopped": True,
                "retainedChainstate": True,
                "poolStarted": False,
                "peers": 0,
            }
        ),
        flush=True,
    )


def interrupted(signum, _frame):
    sys.exit(128 + signum)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, interrupted)
    os.umask(0o077)
    setup()
    for rollback in (False, True):
        with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
            exercise(Path(tmp), rollback)
