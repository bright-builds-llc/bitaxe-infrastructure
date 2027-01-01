"""Single-use foreground supervision for the offline installation rehearsal."""

import os
import subprocess
import time
from dataclasses import dataclass

from install_window import check_window, ready, retire
from policy import require
from prepare_deployment import write_private


@dataclass(frozen=True)
class Deadline:
    stop: int
    monotonic_stop: float

    @classmethod
    def arm(cls, review):
        # Elapsed time also bounds the run if the wall clock steps backward.
        tick = time.monotonic()
        now = time.time()
        check_window(review, now, starting=True)
        return cls(review["stopAt"], tick + (review["stopAt"] - now))

    def remaining(self):
        return min(self.stop - time.time(), self.monotonic_stop - time.monotonic())


def stop_owned(child):
    """Stop only this launch's child. Never signal a PID from disk."""
    if child.poll() is None:
        child.terminate()
        try:
            child.wait(timeout=30)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait(timeout=5)
            raise
    require(child.returncode in (0, -15), "unclean shutdown")


def supervise(review, launch, healthy):
    """Launch once and retire on every exit. Both callbacks must be bounded."""
    deadline = Deadline.arm(review)
    target = ready(review)
    # Two contenders can pass ready together. Only the exclusive writer may run
    # or clean up the process. An interrupted claim is never retried in place.
    write_private(target / "claimed", b"single-use\n")
    try:
        require(not os.path.lexists(target / "retired"), "retired before launch")
        require(deadline.remaining() > 0, "elapsed during preflight")
        child = launch(target)
        try:
            observed = False
            startup_limit = time.monotonic() + 30
            while True:
                require(child.poll() is None, "early process exit")
                if os.path.lexists(target / "retired"):
                    return "rollback"
                left = deadline.remaining()
                if left <= 0:
                    require(observed, "deadline before readiness")
                    return "deadline"
                if not observed:
                    require(time.monotonic() < startup_limit, "startup timeout")
                    observed = healthy(child, left)
                time.sleep(min(0.1, max(0, deadline.remaining())))
        finally:
            stop_owned(child)
    finally:
        retire(target)
