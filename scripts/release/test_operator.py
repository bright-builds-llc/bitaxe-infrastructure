"""Use command doubles only. No real Docker, AWS, DNS, mail or credentials."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPTS = Path(__file__).resolve().parents[1]


class Operator(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.env = {"PATH": str(self.root) + os.pathsep + os.environ["PATH"],
                    "BUDGET_INBOX": "test@example.invalid"}
        (self.root / "runtime").mkdir()
        (self.root / "chain").write_text("regtest")
        (self.root / "runtime/hostname").write_text("regtest.bitaxe.brightbuildsllc.us")

    def mock(self, name, body):
        file = self.root / name
        file.write_text("#!/usr/bin/env bash\nset -euo pipefail\n" + body)
        file.chmod(0o700)

    def execute(self, path, *args):
        source = (SCRIPTS / path).read_text().replace("cd /opt/bitaxe", 'cd "$PWD"')
        source = source.replace("/run/bitaxe-m4", "./trial-sockets")
        result = subprocess.run(["bash", "-c", source, "test", *args], env=self.env, cwd=self.root,
                                capture_output=True, text=True, timeout=12)
        self.assertNotIn("test@example.invalid", result.stdout + result.stderr)
        return result

    def test_ordinary_host_checks_preserve_the_dedicated_worker_connection(self):
        # Arrange
        (self.root / "runtime/gate.revision").write_text("test")
        (self.root / "trial-sockets").mkdir()
        for tool in ("curl", "openssl", "docker"):
            self.mock(tool, "touch attempted-probe; exit 1")
        # Act and assert
        for script in ("staging/health", "staging/isolation"):
            with self.subTest(script=script):
                result = self.execute(script)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("single worker connection", result.stderr)
                self.assertFalse((self.root / "attempted-probe").exists())

    def budget(self, fault=""):
        self.env["FAULT"] = fault
        self.mock("aws", r"""
case "$2" in
    list-cost-allocation-tags) if [[ $FAULT == tag ]]; then echo Inactive; else echo Active; fi ;;
    get-caller-identity) echo 111111111111 ;;
    describe-budget)
        echo '{"Budget":{"BudgetName":"bitaxe-staging","BudgetType":"COST","TimeUnit":"MONTHLY","BudgetLimit":{"Amount":"150.00","Unit":"USD"},"CostFilters":{"TagKeyValue":["user:Project$bitaxe-staging"]}}}' |
            jq 'if env.FAULT=="scope" then .Budget.CostFilters={} else . end' ;;
    describe-notifications-for-budget)
        jq -n '{Notifications:([50,80,100]|map({Threshold:.,NotificationType:"ACTUAL",
          ComparisonOperator:"GREATER_THAN",ThresholdType:"PERCENTAGE"}))} |
          if env.FAULT=="missing" then del(.Notifications[2])
          elif env.FAULT=="amount" then .Notifications[0].ThresholdType="ABSOLUTE_VALUE"
          elif env.FAULT=="default" then del(.Notifications[].ThresholdType) else . end' ;;
    describe-subscribers-for-notification)
        [[ "$*" == *PERCENTAGE* ]]
        jq -n '{Subscribers:[{SubscriptionType:"EMAIL",Address:
          (if env.FAULT=="subscriber" then "other@example.invalid" else env.BUDGET_INBOX end)}]}' ;;
    *) touch unexpected; exit 2 ;;
esac
""")
        result = self.execute("staging/budget", "check")
        self.assertFalse((self.root / "unexpected").exists())
        return result.returncode

    def test_read_only_budget(self):
        self.assertEqual(self.budget(), 0)

    def test_default_threshold_requires_explicit_subscriber_check(self):
        self.assertEqual(self.budget("default"), 0)

    def test_incomplete_alerting_refused(self):
        for fault in ["tag", "missing", "scope", "subscriber"]:
            with self.subTest(fault=fault):
                self.assertNotEqual(self.budget(fault), 0)

    def collect(self):
        self.mock("docker", r"""
case "$*" in
    *State.Running*) printf 'sha256:%064d\n' 1 ;;
    *Config.Env*) echo '["MAIL_MODE=local","BWG_ENFORCE_SUBSCRIPTIONS=0","BWG_RENEWAL_STARTS=0","BWG_SPLIT_NETWORK=regtest","BWG_SPLIT_BPS=210"]' ;;
    *sha256sum*) printf '%064d  role\n' 2 ;;
    *) exit 2 ;;
esac
""")
        self.mock("curl", r"""
case "${!#}" in
    */) echo '<script src="/assets/index-one.js"></script>' ;;
    */assets/index-one.js) printf dashboard ;;
    */reference-account-page-entry.js) printf reference ;;
    *) exit 2 ;;
esac
""")
        return self.execute("release/collect-regtest")

    def test_collector_hashes_served_bytes(self):
        result = self.collect()
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["gateBrowser"], hashlib.sha256(b"reference").hexdigest())
        self.assertEqual(report["managementBrowser"], hashlib.sha256(b"dashboard").hexdigest())

    def test_collector_refuses_preview(self):
        (self.root / "runtime/preview.active").touch()
        self.assertNotEqual(self.collect().returncode, 0)

    def test_collector_refuses_other_network(self):
        (self.root / "chain").write_text("other")
        self.assertNotEqual(self.collect().returncode, 0)
