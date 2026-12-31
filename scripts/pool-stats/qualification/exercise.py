"""Private harness only. Probe real loopback sockets before releasing any data."""

import json
import socket
import sys
from pathlib import Path
from subprocess import SubprocessError

from policy import Limits, Refused, require
from runtime import check_runtime, observe_source


def exercise():
    pool, core, core_binary, config, export = sys.argv[1:]

    def inspect(check=check_runtime):
        return check(
            int(pool),
            int(core),
            Path("/verified/hydrapool"),
            Path(core_binary),
            Path(config),
            Path(export),
            "regtest",
            Limits(512, 4096, 8192),
        )

    def rejected(reason):
        try:
            inspect()
        except Refused as error:
            require(str(error) == reason, "unexpected refusal")
            return
        raise RuntimeError("negative control admitted")

    candidate = inspect(observe_source)
    # A local process could reach the backend without a separate listener.
    with socket.create_connection(("127.0.0.1", candidate.stratum), timeout=3):
        rejected("pre-admission connection")

    # Mirror the staging TLS and Gate adapter listener topology on loopback only.
    with socket.socket() as tls, socket.socket() as adapter:
        tls.bind(("127.0.0.1", 3334))
        adapter.bind(("127.0.0.1", 3337))
        tls.listen(1)
        adapter.listen(1)
        with (
            socket.create_connection(adapter.getsockname(), timeout=3),
            socket.create_connection(("127.0.0.1", candidate.stratum), timeout=3),
        ):
            rejected("extra listener")
    require(inspect()[0] == candidate, "unstable source")
    print(
        json.dumps(
            {
                "network": "regtest",
                "privateListeners": 4 + int(candidate.maybe_peer is not None),
                "extraListenersRejected": True,
                "unexpectedClientRejected": True,
                "cleanRecheck": True,
                "consecutiveExports": 2,
            }
        )
    )


try:
    exercise()
except Refused as error:
    sys.exit("Qualification failed at " + str(error))
except (
    KeyError,
    OSError,
    RuntimeError,
    SubprocessError,
    TypeError,
    ValueError,
) as error:
    sys.exit("Qualification failed with " + type(error).__name__)
