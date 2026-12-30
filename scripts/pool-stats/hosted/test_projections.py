"""No credentials, network, mining or live AWS calls."""
import json
from pathlib import Path
import tempfile
import time
import unittest

from projections import FIELDS, PROFILE, SOURCE, observe, publication


class HostedTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.file = self.root / "ordinary-v1.json"
        current = time.time_ns() // 1_000_000
        self.row = dict(time=current, started=current, accepted="0", difficulty="0", best="0", lastShare=0)
        self.instance = "5" * 32
        self.source = dict(self.row, **PROFILE, instance=self.instance)
        self.file.write_text(json.dumps(self.source))

    def test_identity_stays_local(self):
        _, row = observe(self.root, None, [])
        self.assertEqual(set(row), FIELDS)
        self.assertNotIn("instance", row)

    def test_strict_regtest(self):
        self.file.write_text(json.dumps(dict(self.source, network="mainnet")))
        with self.assertRaises(ValueError):
            observe(self.root, None, [])

    def test_no_extra_fields(self):
        self.file.write_text(json.dumps(dict(self.source, address="never-send")))
        with self.assertRaises(ValueError):
            observe(self.root, None, [])

    def test_source_change(self):
        with self.assertRaises(ValueError):
            observe(self.root, "4" * 32, [self.row])

    def test_missing_tick(self):
        before = dict(self.row, time=self.row["time"]-30000)
        with self.assertRaises(ValueError):
            observe(self.root, self.instance, [before])

    def test_wrong_assigned_credit(self):
        self.file.write_text(json.dumps(dict(self.source, accepted="1", difficulty="1",
                                             best="4", lastShare=self.row["time"])))
        with self.assertRaises(ValueError):
            observe(self.root, self.instance, [dict(self.row, time=self.row["time"]-15000)])

    def stage(self):
        dest = self.root / "collector-regtest/snapshots"
        dest.mkdir(parents=True)
        point = dict(time=self.row["time"], segment=self.row["started"], rate=None, trend=None, shares=None)
        live = dict(self.row, rate=None, trend=None, shares=None)
        (dest / "ordinary.json").write_text(json.dumps(dict(SOURCE, version=3, samples=[live])))
        for key in ("1H", "6H", "24H", "7D"):
            history = dict(SOURCE, version=2, range=key, generatedAt=live["time"], points=[point])
            (dest / (key + ".json")).write_text(json.dumps(history))
        return dest

    def test_single_complete_publication(self):
        self.stage()
        result = json.loads(publication(self.root, [self.row]))
        self.assertEqual(set(result), {"ordinary.json", "1H.json", "6H.json", "24H.json", "7D.json"})

    def test_reject_extra_history_field(self):
        history = self.stage() / "6H.json"
        data = json.loads(history.read_bytes())
        data["points"][0]["worker"] = "never-send"
        history.write_text(json.dumps(data))
        with self.assertRaises(ValueError):
            publication(self.root, [self.row])

    def test_reject_partial_generation(self):
        history = self.stage() / "1H.json"
        data = json.loads(history.read_bytes())
        data["generatedAt"] -= 15000
        history.write_text(json.dumps(data))
        with self.assertRaises(ValueError):
            publication(self.root, [self.row])
