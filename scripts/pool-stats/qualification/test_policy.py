"""Local checks for an unactivated candidate. Fixture labels are not payout addresses."""

import hashlib
import os
import tempfile
import unittest
from pathlib import Path

from inspect_source import inspect
from policy import (
    Limits,
    Refused,
    check_export,
    check_layout,
    check_pair,
    inspect_profile,
)
from runtime import listeners

LIMITS = Limits(512, 4096, 8192)
PROFILE = """
[network]
listen_address = ""
dial_peers = []
dns_seed = false
[store]
path = "{root}/store"
[stratum]
hostname = "127.0.0.1"
port = 3456
mode = "hydrapool"
network = "main"
start_difficulty = 4096
minimum_difficulty = 512
maximum_difficulty = 8192
regtest_scaled_difficulty = false
ignore_difficulty = false
solo_address = "bootstrap-fixture"
bootstrap_address = "bootstrap-fixture"
solo_split = true
fee = 210
fee_address = "fee-fixture"
zmqpubhashblock = "tcp://127.0.0.1:28332"
wait_for_chain_sync = false
[bitcoinrpc]
url = "http://127.0.0.1:8332/"
[logging]
stats_dir = "{root}/metrics"
[api]
hostname = "127.0.0.1"
port = 46884
"""


class CandidateChecks(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.config = self.root / "pool.toml"
        self.config.write_text(PROFILE.format(root=self.root))
        self.config.chmod(0o600)

    def profile(self, **env):
        return inspect_profile(
            self.config, self.root / "export", "mainnet", LIMITS, env
        )

    def change(self, before, after):
        text = self.config.read_text()
        self.assertIn(before, text)
        self.config.write_text(text.replace(before, after))

    def test_reviewed_immutable_inputs(self):
        binary = Path(os.sys.executable).resolve()
        info = {
            "path": str(binary),
            "sha256": hashlib.sha256(binary.read_bytes()).hexdigest(),
        }
        review = {
            "pool": info,
            "core": info,
            "config": str(self.config),
            "export": str(self.root / "export"),
            "configSha256": hashlib.sha256(self.config.read_bytes()).hexdigest(),
            "network": "mainnet",
            "minimum": 512,
            "initial": 4096,
            "maximum": 8192,
        }
        self.assertEqual(inspect(review, []), "profile")
        self.change("fee-fixture", "changed-private-value")
        with self.assertRaisesRegex(Refused, "^different reviewed profile$"):
            inspect(review, [])

    def test_effective_overrides_refused(self):
        for key in (
            "BWG_POOL_UPSTREAM_STRATUM_ADDRESS",
            "P2POOL_STRATUM__PORT",
            "P2POOL_LOGGING__STATS_DIR",
            "p2pool_stratum__network",
            "HYDRAPOOL_CONFIG",
        ):
            with (
                self.subTest(key=key),
                self.assertRaisesRegex(Refused, "^runtime override$"),
            ):
                self.profile(**{key: "never-print"})

    def test_auth_values_are_never_part_of_result(self):
        profile = self.profile(P2POOL_BITCOINRPC__PASSWORD="private-value")
        self.assertNotIn("private-value", repr(profile))

    def test_conflicting_profile(self):
        for before, after in [
            ('network = "main"', 'network = "regtest"'),
            ("fee = 210", "fee = 150"),
            ("solo_split = true", "solo_split = false"),
            ("3456", "3336"),
            ("3456", "46884"),
            ("minimum_difficulty = 512", "minimum_difficulty = 8193"),
            ("wait_for_chain_sync = false", "wait_for_chain_sync = true"),
            ("ignore_difficulty = false", "ignore_difficulty = true"),
            ("regtest_scaled_difficulty = false", "regtest_scaled_difficulty = true"),
            ("fee-fixture", "bootstrap-fixture"),
            ("fee-fixture", "REQUIRED_APPROVED_SERVICE_ADDRESS"),
            ("127.0.0.1", "0.0.0.0"),
            ("fee = 210", "fee = 210\ndonation = 10"),
            ("fee = 210", "fee = 210\nrequire_job_admission = true"),
            ("dns_seed = false", ""),
            ("dns_seed = false", "dns_seed = true"),
            ("dns_seed = false", 'dns_seed = false\nexternal_address = "example"'),
            ("dial_peers = []", 'dial_peers = ["unknown"]'),
            ('listen_address = ""', 'listen_address = "/ip4/127.0.0.1/tcp/3845"'),
            ("8332", "18443"),
            ("28332", "38332"),
        ]:
            with self.subTest(setting=before), self.assertRaises(Refused):
                self.config.write_text(
                    PROFILE.format(root=self.root).replace(before, after)
                )
                self.profile()

    def test_old_metrics_are_not_a_fresh_launch(self):
        candidate = self.profile()
        (self.root / "metrics").mkdir()
        with self.assertRaisesRegex(Refused, "existing"):
            check_layout(candidate.paths, self.root, True)

    def test_reject_shared_state(self):
        paths = self.profile().paths
        with self.assertRaisesRegex(Refused, "shared"):
            check_layout((paths[0], paths[0], paths[2]), self.root, True)

    def test_reject_symlinked_state(self):
        paths = self.profile().paths
        paths[0].symlink_to(self.root)
        with self.assertRaisesRegex(Refused, "alias"):
            check_layout(paths, self.root, False)

    def test_reject_world_readable_profile(self):
        self.config.chmod(0o644)
        with self.assertRaisesRegex(Refused, "permissions"):
            self.profile()

    def test_actual_boundaries(self):
        candidate = self.profile()
        data = {
            "version": 1,
            "network": "mainnet",
            "profile": "ordinary-solo",
            "minimum": "512",
            "initial": "4096",
            "maximum": "8192",
            "instance": "a" * 32,
            "started": 900,
            "time": 1000,
            "accepted": "0",
            "best": "0",
            "lastShare": 0,
            "difficulty": "0",
        }
        check_export(data, candidate, 1100)
        for key, value in [
            ("network", "regtest"),
            ("maximum", "16384"),
            ("best", "1"),
            ("accepted", "1"),
            ("worker", "secret"),
            ("started", 1200),
        ]:
            with self.subTest(key=key), self.assertRaises(Refused):
                check_export({**data, key: value}, candidate, 1100)
        with self.assertRaisesRegex(Refused, "freshness"):
            check_export(data, candidate, 36000)

    def test_listener_ownership(self):
        text = "\n".join(
            f'LISTEN 0 32 127.0.0.1:{port} 0.0.0.0:* users:(("x",pid={pid},fd=5))'
            for port, pid in [(3456, 1), (46884, 1), (8332, 2), (28332, 2)]
        )
        candidate = self.profile()
        listeners(text, 1, 2, candidate)
        for changed in [
            text.replace("pid=1", "pid=2"),
            text.replace("127.0.0.1", "0.0.0.0"),
            text.replace("pid=1", "pid=1,pid=3"),
            text.splitlines()[0],
        ]:
            with self.assertRaises(Refused):
                listeners(changed, 1, 2, candidate)

    def test_cadence(self):
        first = {"instance": "a", "started": 500, "time": 1000}
        check_pair(first, {**first, "time": 16001})
        for at in (1000, 800, 31000):
            with self.subTest(at=at), self.assertRaisesRegex(Refused, "cadence"):
                check_pair(first, {**first, "time": at})

    def test_restart_during_inspection(self):
        first = {"instance": "a", "started": 500, "time": 1000}
        with self.assertRaisesRegex(Refused, "restart"):
            check_pair(first, {**first, "instance": "b", "time": 16000})
