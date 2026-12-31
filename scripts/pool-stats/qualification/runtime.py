"""Read-only inspection inside the dedicated Linux network and PID namespaces."""

import json
import os
import re
import subprocess
import time
from pathlib import Path

from policy import (
    check_export,
    check_layout,
    check_pair,
    inspect_profile,
    read_private,
    require,
)


def listeners(text, pool_pid, core_pid, candidate):
    expected = {
        candidate.stratum: pool_pid,
        candidate.api: pool_pid,
        candidate.rpc: core_pid,
        candidate.zmq: core_pid,
    }
    require(pool_pid != core_pid and len(expected) == 4, "listener ownership")
    if candidate.maybe_peer is not None:
        expected[candidate.maybe_peer] = pool_pid
    observed = set()
    for line in text.splitlines():
        columns = line.split()
        require(len(columns) >= 6 and columns[0] == "LISTEN", "unresolved listener")
        address, _, port_text = columns[3].rpartition(":")
        require(
            address == "127.0.0.1" and port_text.isdecimal(), "non-loopback listener"
        )
        port = int(port_text)
        owners = [int(pid) for pid in re.findall(r"pid=(\d+),", line)]
        require(port in expected and port not in observed, "extra listener")
        require(owners == [expected[port]], "unverified listener owner")
        observed.add(port)
    require(observed == expected.keys(), "missing listener")


def command(*args):
    return subprocess.check_output(
        args, text=True, timeout=5, stderr=subprocess.DEVNULL
    )


def check_runtime(
    pool_pid, core_pid, binary, core_binary, config, export, network, limits
):
    """Reject shared listeners and unaccounted connections before first admission."""
    origin = Path("/proc/self/ns/net")
    for pid, executable in [(pool_pid, binary), (core_pid, core_binary)]:
        require(origin.samefile(f"/proc/{pid}/ns/net"), "different network namespace")
        require(executable.samefile(f"/proc/{pid}/exe"), "unexpected executable")
    proc = Path("/proc") / str(pool_pid)
    arguments = (proc / "cmdline").read_bytes().split(b"\0")
    require(
        arguments[1:]
        == [b"--config", bytes(config), b"--ordinary-stats-dir", bytes(export), b""],
        "runtime arguments",
    )
    environment = dict(
        os.fsdecode(v).split("=", 1)
        for v in (proc / "environ").read_bytes().split(b"\0")
        if v
    )
    candidate = inspect_profile(config, export, network, limits, environment)
    check_layout(candidate.paths, config.parent, fresh=False)
    listeners(command("ss", "-Hlnpt"), pool_pid, core_pid, candidate)
    require(
        not command(
            "ss",
            "-Hnt",
            "state",
            "established",
            f"( sport = :{candidate.stratum} or dport = :{candidate.stratum} )",
        ).strip(),
        "pre-admission connection",
    )
    source = json.loads(read_private(export / "ordinary-v1.json", 4096))
    check_export(source, candidate, time.time_ns() // 1_000_000)
    return candidate, source


def observe_source(*args):
    """Reinspect both socket ownership and export continuity after a fresh tick."""
    candidate, first = check_runtime(*args)
    deadline = time.monotonic() + 21
    while time.monotonic() < deadline:
        time.sleep(0.5)
        current = json.loads(
            read_private(candidate.paths[-1] / "ordinary-v1.json", 4096)
        )
        if current != first:
            confirmed, second = check_runtime(*args)
            require(candidate == confirmed, "profile drift")
            check_pair(first, second)
            return confirmed
    require(False, "no new export")
