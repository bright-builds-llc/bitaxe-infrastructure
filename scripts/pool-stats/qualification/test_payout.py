"""Synthetic scripts only. No wallets or spendable test funds are needed."""

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

from policy import Refused
from review_payout import check_outputs, review
from test_policy import PROFILE

# Core decodescript of 0014 followed by 20 copies of 11, 22 and 33 respectively.
# Never use these dummy destinations to receive funds.
SERVICE = "bc1qzyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3h8ffkz"
BOOT = "bc1qyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zc6v074"
MINER = "bc1qxvenxvenxvenxvenxvenxvenxvenxven2ymjt8"
FEE_SCRIPT = "0014" + "11" * 20
BOOT_SCRIPT = "0014" + "22" * 20
MINER_SCRIPT = "0014" + "33" * 20
PADDING = "6a020000"
COMMITMENT = "6a20" + "11" * 32


def output(sats, script):
    return {"value": Decimal(sats).scaleb(-8), "scriptPubKey": {"hex": script}}


def coinbase(miner=MINER_SCRIPT, fee=6720000):
    def txout(sats, script):
        return sats.to_bytes(8, "little").hex() + f"{len(script) // 2:02x}" + script

    return (
        "0200000001"
        + "00" * 32
        + "ffffffff0403010203ffffffff04"
        + txout(320000000 - fee, miner)
        + txout(fee, FEE_SCRIPT)
        + txout(0, PADDING)
        + txout(0, COMMITMENT)
        + "00000000"
    )


class OutputTests(unittest.TestCase):
    def setUp(self):
        self.outputs = [
            output(313280000, MINER_SCRIPT),
            output(6720000, FEE_SCRIPT),
            output(0, PADDING),
            output(0, COMMITMENT),
        ]
        self.tx = {"vin": [{"coinbase": "03010203"}], "vout": self.outputs}

    def check(self, reward=320000000):
        check_outputs(self.tx, MINER_SCRIPT, FEE_SCRIPT, reward)

    def test_fee_rounding_boundary(self):
        for reward, fee in [(5000001047, 105000021), (5000001048, 105000022)]:
            with self.subTest(reward=reward):
                self.outputs[0] = output(reward - fee, MINER_SCRIPT)
                self.outputs[1] = output(fee, FEE_SCRIPT)
                self.check(reward)

    def test_wrong_reward(self):
        with self.assertRaisesRegex(Refused, "amount"):
            self.check(320000001)

    def test_overpay_by_one_satoshi(self):
        self.outputs[:2] = [
            output(313279999, MINER_SCRIPT),
            output(6720001, FEE_SCRIPT),
        ]
        with self.assertRaisesRegex(Refused, "amount"):
            self.check()

    def test_bootstrap_substitution(self):
        self.outputs[0] = output(313280000, BOOT_SCRIPT)
        with self.assertRaisesRegex(Refused, "script"):
            self.check()

    def test_service_substitution(self):
        self.outputs[1] = output(6720000, BOOT_SCRIPT)
        with self.assertRaisesRegex(Refused, "script"):
            self.check()

    def test_other_spendable_output(self):
        self.outputs.append(output(0, BOOT_SCRIPT))
        with self.assertRaisesRegex(Refused, "unexpected output"):
            self.check()

    def test_value_sent_to_data_output(self):
        self.outputs[2] = output(1, PADDING)
        with self.assertRaisesRegex(Refused, "unexpected output"):
            self.check()

    def test_ordinary_transfer(self):
        self.tx["vin"] = [{"txid": "00" * 32}]
        with self.assertRaisesRegex(Refused, "coinbase input"):
            self.check()


class ReviewTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        self.manifest = root / "review.json"
        self.expected = root / "destinations.json"
        self.config = root / "pool.toml"
        self.raw = root / "coinbase.hex"
        self.record = {
            "policy": "degen-pool-v1",
            "fee_address": SERVICE,
            "bootstrap_address": BOOT,
        }
        self.write_candidate()

    def write_candidate(self):
        self.config.write_text(
            PROFILE.format(root=self.config.parent)
            .replace("fee-fixture", self.record["fee_address"])
            .replace("bootstrap-fixture", self.record["bootstrap_address"])
        )
        self.manifest.write_text(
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
        self.expected.write_text(json.dumps(self.record))
        for file in (self.manifest, self.config, self.expected):
            file.chmod(0o600)

    def check(self):
        return review(Path("unused"), self.manifest, self.expected)

    def test_swapped_destinations(self):
        self.expected.write_text(
            json.dumps(
                {**self.record, "fee_address": BOOT, "bootstrap_address": SERVICE}
            )
        )
        with self.assertRaisesRegex(Refused, "destination mismatch"):
            self.check()

    def test_changed_toml(self):
        self.config.write_text(self.config.read_text() + "\n")
        with self.assertRaisesRegex(Refused, "different reviewed profile"):
            self.check()

    def test_ambiguous_record(self):
        self.expected.write_text('{"policy":"x","policy":"y"}')
        with self.assertRaisesRegex(Refused, "duplicate"):
            self.check()

    def test_shared_record(self):
        self.expected.chmod(0o644)
        with self.assertRaisesRegex(Refused, "permissions"):
            self.check()

    def test_review_valid_pair(self):
        # Arrange
        scripts = [
            {"isvalid": True, "scriptPubKey": s} for s in (FEE_SCRIPT, BOOT_SCRIPT)
        ]
        with patch("review_payout.decode", return_value=scripts):
            # Act
            stage = self.check()
        # Assert
        self.assertEqual(stage, "destinations")

    def test_wrong_policy(self):
        self.record["policy"] = "other"
        self.write_candidate()
        with self.assertRaisesRegex(Refused, "policy record"):
            self.check()

    def test_equivalent_scripts(self):
        with (
            patch(
                "review_payout.decode",
                return_value=[{"isvalid": True, "scriptPubKey": FEE_SCRIPT}] * 2,
            ),
            self.assertRaisesRegex(Refused, "duplicate output script"),
        ):
            self.check()

    def test_invalid_network(self):
        with (
            patch(
                "review_payout.decode",
                return_value=[{"isvalid": False}, {"isvalid": True}],
            ),
            self.assertRaisesRegex(Refused, "invalid mainnet fee_address"),
        ):
            self.check()

    def run_cli(self, *extra):
        result = subprocess.run(
            [
                sys.executable,
                "-B",
                Path(__file__).with_name("review_payout.py"),
                os.environ["PAYOUT_TEST_CORE"],
                self.manifest,
                self.expected,
                *extra,
            ],
            check=False,
            capture_output=True,
            text=True,
            timeout=75,
        )
        for protected in [
            self.record["fee_address"],
            BOOT,
            MINER,
            str(self.config.parent),
            coinbase(),
        ]:
            self.assertNotIn(protected, result.stdout + result.stderr)
        return result

    @unittest.skipUnless(
        os.getenv("PAYOUT_TEST_CORE"), "optional pinned Linux Core archive"
    )
    def test_core_roundtrip(self):
        # Arrange and check the address-only phase first.
        result = self.run_cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["verified"], "destinations")

        # Act and assert against raw coinbases decoded by walletless mainnet Core.
        self.record.update(miner_address=MINER, rewardSats=320000000)
        self.write_candidate()
        for raw, reason in [
            (coinbase(), ""),
            (coinbase(BOOT_SCRIPT), "payout script"),
            (coinbase(fee=6720001), "payout amount"),
        ]:
            with self.subTest(reason=reason):
                self.raw.write_text(raw)
                self.raw.chmod(0o600)
                result = self.run_cli(self.raw)
                if reason:
                    self.assertEqual(result.returncode, 1)
                    self.assertIn(reason, result.stderr)
                else:
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual(
                        json.loads(result.stdout),
                        {
                            "policy": "degen-pool-v1",
                            "verified": "coinbase-payouts",
                            "activation": False,
                        },
                    )

    @unittest.skipUnless(
        os.getenv("PAYOUT_TEST_CORE"), "optional pinned Linux Core archive"
    )
    def test_core_refuses_invalid_destinations(self):
        for value in (
            SERVICE[:-1] + "a",
            "bcrt1qzyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3lgth6c",
        ):
            with self.subTest(value=value):
                self.refuse_address(value)

    def refuse_address(self, value):
        self.record["fee_address"] = value
        self.write_candidate()
        result = self.run_cli()
        self.assertEqual(result.returncode, 1)
        self.assertEqual(
            result.stderr.strip(),
            "Private payout refused at invalid mainnet fee_address",
        )
