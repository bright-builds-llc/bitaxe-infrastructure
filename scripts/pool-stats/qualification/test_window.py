"""Installation and rollback checks. Synthetic fixtures never authorize a host."""

import json
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from install_window import TIMER, deadline_timer, digest, install, ready, retire
from policy import Refused
from prepare_deployment import prepare, write_private
from test_payout import BOOT, SERVICE
from window_guard import Deadline, supervise


def fixture(base, core, pool, seconds=90):
    """Prepare a synthetic review for test binaries in an isolated workspace."""
    draft = base / "draft"
    target = base / "release"
    state = target / "state"
    plan = base / "plan.json"

    limits = {"minimum": 512, "initial": 4096, "maximum": 8192}
    write_private(
        plan,
        json.dumps(
            {
                **limits,
                "root": str(state),
                "policy": "degen-pool-v1",
                "stratumPort": 3456,
                "apiPort": 46884,
                "fee_address": SERVICE,
                "bootstrap_address": BOOT,
            }
        ).encode(),
    )
    prepare(plan, draft)
    now = int(time.time())
    review = {
        **limits,
        "config": str(state / "pool.toml"),
        "export": str(state / "export"),
        "configSha256": digest((draft / "pool.toml.disabled").read_bytes()),
        "coreConfigSha256": digest((draft / "bitcoin.conf.disabled").read_bytes()),
        "network": "mainnet",
        "policy": "degen-pool-v1",
        "startAt": now,
        "stopAt": now + seconds,
    }
    for key, binary in (("core", core), ("pool", pool)):
        review[key] = {"path": str(binary), "sha256": digest(binary.read_bytes())}
    return draft, target, review


class InstallTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()
        for name in ("core", "pool"):
            write_private(self.base / name, name.encode())
            (self.base / name).chmod(0o700)
        self.draft, self.target, self.review = fixture(
            self.base, self.base / "core", self.base / "pool"
        )

    def install(self):
        install(self.draft, self.review)

    def test_exact_files_and_utc_timer(self):
        self.install()
        self.assertEqual(ready(self.review), self.target)
        self.assertEqual(
            (self.target / "state/pool.toml").read_bytes(),
            (self.draft / "pool.toml.disabled").read_bytes(),
        )
        self.assertIn(b"OnCalendar=2027-01-02 19:11:09 UTC", deadline_timer(1798917069))
        self.assertEqual(
            {p.name for p in self.target.iterdir()},
            {"state", "bitcoin.conf", TIMER, "installed"},
        )

    def test_changed_input_even_with_rewritten_manifest(self):

        file = self.draft / "pool.toml.disabled"
        file.write_bytes(file.read_bytes() + b"\n")
        manifest = self.draft / "candidate.json"
        obj = json.loads(manifest.read_bytes())
        obj["sha256"][file.name] = digest(file.read_bytes())
        manifest.write_text(json.dumps(obj))
        with self.assertRaisesRegex(Refused, "manifest"):
            self.install()
        self.assertFalse(self.target.exists())

    def test_changed_core_profile(self):
        (self.draft / "bitcoin.conf.disabled").write_text("networkactive=1")
        with self.assertRaisesRegex(Refused, "draft integrity"):
            self.install()
        self.assertFalse(self.target.exists())

    def test_untrusted_binary(self):
        (self.base / "pool").write_bytes(b"other")
        with self.assertRaisesRegex(Refused, "binary digest"):
            self.install()
        self.assertFalse(self.target.exists())

    def test_no_overwrite(self):
        self.install()
        with self.assertRaises(FileExistsError):
            self.install()
        self.assertEqual(ready(self.review), self.target)

    def test_interrupted_install_cannot_start(self):
        with (
            patch("install_window.inspect", side_effect=OSError),
            self.assertRaises(OSError),
        ):
            self.install()
        self.assertFalse((self.target / "installed").exists())
        with self.assertRaises(FileNotFoundError):
            ready(self.review)

    def test_refuse_symlink_parent(self):
        alias = self.base / "alias"
        alias.symlink_to(self.base)
        self.review.update(
            config=str(alias / "release/state/pool.toml"),
            export=str(alias / "release/state/export"),
        )
        with self.assertRaisesRegex(Refused, "directory identity"):
            self.install()

    def test_window_length_and_expiry(self):
        for stop in (
            self.review["startAt"] - 1,
            self.review["startAt"] + 72 * 3600 + 1,
            True,
        ):
            with self.subTest(stop=stop), self.assertRaisesRegex(Refused, "window"):
                install(self.draft, {**self.review, "stopAt": stop})

    def test_install_before_window_does_not_authorize_start(self):
        self.review["startAt"] += 50
        self.install()
        with self.assertRaisesRegex(Refused, "window not open"):
            ready(self.review)

    def test_reviewed_deadline_cannot_be_extended(self):
        self.install()
        self.review["stopAt"] += 60
        with self.assertRaisesRegex(Refused, "review changed"):
            ready(self.review)

    def test_modified_timer_rejected_before_launch(self):
        self.install()
        (self.target / TIMER).write_bytes(deadline_timer(self.review["stopAt"] + 1))
        launch = Mock()
        with self.assertRaisesRegex(Refused, "deadline drift"):
            supervise(self.review, launch, Mock())
        launch.assert_not_called()

    def test_clock_adjustment_never_extends_run(self):
        limit = Deadline(1000, 20)
        with (
            patch("time.time", return_value=100),
            patch("time.monotonic", return_value=21),
        ):
            self.assertLess(limit.remaining(), 0)
        with (
            patch("time.time", return_value=1001),
            patch("time.monotonic", return_value=2),
        ):
            self.assertLess(limit.remaining(), 0)

    def test_preflight_cannot_consume_deadline(self):
        self.install()
        launch = Mock()
        with (
            patch.object(Deadline, "remaining", return_value=-1),
            self.assertRaisesRegex(Refused, "elapsed"),
        ):
            supervise(self.review, launch, Mock())
        launch.assert_not_called()

    def test_retirement_preserves_state_and_refuses_reuse(self):
        self.install()
        data = self.target / "state/store"
        data.write_bytes(b"keep")
        retire(self.target)
        retire(self.target)
        self.assertEqual(data.read_bytes(), b"keep")
        with self.assertRaisesRegex(Refused, "used"):
            ready(self.review)

    def test_rollback_during_startup(self):
        self.install()
        child = Mock(returncode=0)
        child.poll.return_value = None
        self.assertEqual(
            supervise(self.review, lambda _: child, lambda *_: retire(self.target)),
            "rollback",
        )
        child.terminate.assert_called_once()
        child.wait.assert_called_once()
        with self.assertRaisesRegex(Refused, "used"):
            ready(self.review)

    def test_failed_health_check_stops_owned_process(self):
        self.install()
        child = Mock(returncode=0)
        child.poll.return_value = None
        with self.assertRaises(OSError):
            supervise(self.review, lambda _: child, Mock(side_effect=OSError))
        child.terminate.assert_called_once()
        self.assertTrue((self.target / "retired").exists())

    def test_failed_launch_retires_release(self):
        self.install()
        with self.assertRaises(OSError):
            supervise(self.review, Mock(side_effect=OSError), Mock())
        self.assertTrue((self.target / "retired").exists())

    def test_cli_install_check_and_retire(self):
        # Arrange
        manifest = self.base / "review.json"
        write_private(manifest, json.dumps(self.review).encode())
        script = Path(__file__).with_name("install_window.py")
        # Act and assert each operator step, including the retired check.
        for action, code in (
            ("install", 0),
            ("check", 0),
            ("retire", 0),
            ("retire", 0),
            ("check", 1),
        ):
            with self.subTest(action=action, code=code):
                result = subprocess.run(
                    [
                        sys.executable,
                        "-B",
                        script,
                        action,
                        manifest,
                        *([self.draft] if action == "install" else []),
                    ],
                    check=False,
                    capture_output=True,
                    text=True,
                    timeout=10,
                )
                self.assertEqual(result.returncode, code, result.stderr)
                for value in (
                    str(self.base),
                    BOOT,
                    SERVICE,
                    self.review["configSha256"],
                ):
                    self.assertNotIn(value, result.stdout + result.stderr)
                if not code:
                    self.assertEqual(
                        json.loads(result.stdout),
                        {"action": action, "activation": False},
                    )

    def test_executable_replaced_after_install(self):
        self.install()
        (self.base / "pool").write_bytes(b"different binary")
        with self.assertRaisesRegex(Refused, "binary digest"):
            ready(self.review)

    def test_claim_prevents_competing_launch(self):
        self.install()
        write_private(self.target / "claimed", b"single-use")
        launch = Mock()
        with self.assertRaisesRegex(Refused, "used"):
            supervise(self.review, launch, Mock())
        launch.assert_not_called()
        self.assertFalse((self.target / "retired").exists())

    def test_timeout_escalates_and_reports_unclean_exit(self):
        self.install()
        child = Mock()
        child.poll.return_value = None
        child.wait.side_effect = [subprocess.TimeoutExpired("fake", 30), -9]
        with self.assertRaises(subprocess.TimeoutExpired):
            supervise(self.review, lambda _: child, lambda *_: retire(self.target))
        child.kill.assert_called_once()
        self.assertTrue((self.target / "retired").exists())
