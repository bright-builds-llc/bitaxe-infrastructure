"""Check closed configuration preparation using synthetic inputs only."""

import hashlib
import json
import os
import stat
import subprocess
import sys
import tempfile
import tomllib
import unittest
from pathlib import Path

from policy import Refused
from prepare_deployment import prepare
from review_payout import review
from test_payout import BOOT, SERVICE


class DeploymentTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()
        self.plan = self.base / "plan.json"
        self.output = self.base / "draft"
        self.config = self.output / "pool.toml.disabled"
        self.node = self.output / "bitcoin.conf.disabled"
        self.wallet = {
            "policy": "degen-pool-v1",
            "bootstrap_address": BOOT,
            "fee_address": SERVICE,
        }
        self.parameters = dict(
            self.wallet,
            root="/var/lib/degen-private",
            minimum=512,
            initial=4096,
            maximum=8192,
            stratumPort=3456,
            apiPort=46884,
        )
        self.write_plan()

    def write_plan(self, **changes):
        self.plan.write_text(json.dumps({**self.parameters, **changes}))
        self.plan.chmod(0o600)

    def test_closed_endpoints(self):
        prepare(self.plan, self.output)
        pool = tomllib.loads(self.config.read_text())
        self.assertEqual(pool["stratum"]["fee"], 210)
        self.assertEqual(pool["stratum"]["zmqpubhashblock"], "tcp://127.0.0.1:28332")
        self.assertEqual(pool["bitcoinrpc"], {"url": "http://127.0.0.1:8332/"})
        self.assertFalse(pool["network"]["dns_seed"])

    def test_core_networking_stays_off(self):
        prepare(self.plan, self.output)
        active = [
            l for l in self.node.read_text().splitlines() if l and not l.startswith("#")
        ]
        self.assertEqual(
            active,
            [
                "chain=main",
                "disablewallet=1",
                "networkactive=0",
                "listen=0",
                "listenonion=0",
                "prune=50000",
                "txindex=0",
                "blockfilterindex=0",
                "maxuploadtarget=1000",
                "server=1",
                "[main]",
                "rpcbind=127.0.0.1",
                "rpcallowip=127.0.0.1",
                "rpcport=8332",
                "zmqpubhashblock=tcp://127.0.0.1:28332",
            ],
        )

    def test_no_approval_or_activation(self):
        prepare(self.plan, self.output)
        manifest = json.loads((self.output / "candidate.json").read_bytes())
        self.assertEqual(
            manifest,
            {
                "activation": False,
                "reviewed": False,
                "sha256": {
                    p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                    for p in (self.node, self.config)
                },
            },
        )

    def test_private_output_modes(self):
        prepare(self.plan, self.output)
        self.assertEqual(stat.S_IMODE(self.output.stat().st_mode), 0o700)
        for file in self.output.iterdir():
            self.assertEqual(stat.S_IMODE(file.stat().st_mode), 0o600)

    def test_unchanged_inputs_reproduce_exact_draft(self):
        other = self.base / "other"
        prepare(self.plan, self.output)
        prepare(self.plan, other)
        for file in self.output.iterdir():
            self.assertEqual(file.read_bytes(), (other / file.name).read_bytes())

    def test_existing_state_preserved(self):
        self.output.mkdir()
        self.config.write_text("previous")
        with self.assertRaises(FileExistsError):
            prepare(self.plan, self.output)
        self.assertEqual(self.config.read_text(), "previous")
        self.assertFalse(self.node.exists())

    def test_reject_repository(self):
        (self.base / ".git").mkdir()
        with self.assertRaisesRegex(Refused, "repository"):
            prepare(self.plan, self.output)

    def test_reject_shared_plan(self):
        self.plan.chmod(0o644)
        with self.assertRaisesRegex(Refused, "permissions"):
            prepare(self.plan, self.output)

    def test_reject_malformed_inputs_before_delivery(self):
        for changes in [
            {"initial": True},
            {"maximum": 1},
            {"stratumPort": 3336},
            {"apiPort": 8332},
            {"root": "/var/data/../pool"},
            {"root": '/pool"\n[network]'},
            {"fee_address": BOOT},
            {"fee_address": 'x"\nfee=0'},
            {"policy": "other"},
            {"fee": 100},
            {"password": "hidden"},
        ]:
            with self.subTest(field=list(changes)):
                self.write_plan(**changes)
                with self.assertRaises(Refused):
                    prepare(self.plan, self.output)
                self.assertFalse(self.output.exists())

    def test_cli_redacts_private_inputs(self):
        for port, code in [(3336, 1), (3456, 0)]:
            with self.subTest(port=port):
                self.write_plan(stratumPort=port)
                result = subprocess.run(
                    [
                        sys.executable,
                        "-B",
                        Path(__file__).with_name("prepare_deployment.py"),
                        self.plan,
                        self.output,
                    ],
                    capture_output=True,
                    text=True,
                    check=False,
                    timeout=10,
                )
                self.assertEqual(result.returncode, code)
                for private in (BOOT, SERVICE, str(self.base), self.parameters["root"]):
                    self.assertNotIn(private, result.stdout + result.stderr)

    @unittest.skipUnless(
        os.getenv("PAYOUT_TEST_CORE"), "optional pinned Linux Core archive"
    )
    def test_offline_wallet_review_consumes_rendered_toml(self):
        # Arrange an independent synthetic review after rendering.
        prepare(self.plan, self.output)
        manifest = self.base / "review.json"
        expected = self.base / "wallet.json"
        manifest.write_text(
            json.dumps(
                {
                    "network": "mainnet",
                    "config": str(self.config),
                    "configSha256": hashlib.sha256(
                        self.config.read_bytes()
                    ).hexdigest(),
                }
            )
        )
        expected.write_text(json.dumps(self.wallet))
        for file in (manifest, expected):
            file.chmod(0o600)
        # Act
        stage = review(Path(os.environ["PAYOUT_TEST_CORE"]), manifest, expected)
        # Assert
        self.assertEqual(stage, "destinations")
