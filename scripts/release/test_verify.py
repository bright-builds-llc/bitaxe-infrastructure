"""Disposable repositories and synthetic binaries only."""
import copy
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

import verify as v


def write(file, value):
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_bytes(value if isinstance(value, bytes) else value.encode())


def commit(path):
    for args in [["init", "-q"], ["add", "."], ["-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
                                              "commit", "--no-gpg-sign", "-qm", "fixture"]]:
        subprocess.run(["git", "-C", path, *args], check=True)
    return v.git(path, "rev-parse", "HEAD")


def fixture(root):
    sources = {}
    for name in reversed(v.REPOS):
        path = root / name
        write(path / ".gitignore", "/dist/\n")
        for rel in v.REPOS[name]:
            write(path / rel, "fixture")
        if name == v.GATE:
            vector = dict(v.POLICY, request={"policyId": "subscription_renewal_v1", "environment": "regtest"})
            write(path / v.REPOS[name][-1], json.dumps(vector))
            for role in ["gate_authority", "pool_adapter", "relying_service"]:
                write(path / "migrations" / role / "001.sql", "SELECT 1;")
        if name == v.POOL:
            sha = sources["p2poolv2-p1-port"]["commit"]
            repo = "https://github.com/bright-builds-llc/p2poolv2"
            packages = ["bitcoindrpc", "p2poolv2_cli", "p2poolv2_lib", "p2poolv2_api", "p2poolv2_wallet", "p2poolv2_config"]
            write(path / "Cargo.toml", "[dependencies]\n" + "".join(
                f'{p} = {{ git = "{repo}", rev = "{sha}" }}\n' for p in packages[:4]))
            write(path / "Cargo.lock", "".join(
                f'[[package]]\nname="{p}"\nsource="git+{repo}?rev={sha}#{sha}"\n' for p in packages))
        if name == "bitaxe-infrastructure":
            for file, repo in [("build-gate", v.GATE), ("prepare", v.MANAGEMENT), ("build-pool", v.POOL)]:
                write(path / "scripts/staging" / file, "revision=" + sources[repo]["commit"] + "\n")
        sources[name] = {"commit": commit(path), "files": {p: v.digest(path / p) for p in v.REPOS[name]}}
    gate = root / v.GATE
    archive = root / "archive"
    for name in v.ARCHIVE:
        write(archive / name, name)
    write(archive / "COMMIT", sources["bitaxe-esp-miner-c"]["commit"])
    write(archive / "esp-miner.bin", bytes(176) + bytes.fromhex(v.digest(archive / "esp-miner.elf")))
    sums = archive / "SHA256SUMS"
    write(sums, "".join(f"{v.digest(archive / f)}  {f}\n" for f in sorted(v.ARCHIVE)))

    def assets(directory, names):
        for name in names:
            write(directory / name, name)
        return {p: v.digest(directory / p) for p in names}

    web = assets(gate / "dist/reference-page", v.BROWSER)
    dashboard = assets(root / v.MANAGEMENT / "dist", ["index.html", "assets/index-a.js"])
    js = root / v.MANAGEMENT / "dist/assets/index-a.js"
    write(js, sources[v.MANAGEMENT]["commit"] + " 2026-12-27")
    dashboard["assets/index-a.js"] = v.digest(js)
    runtime = dict(network="regtest", basisPoints=210, mail="local", enforcement=False, renewalStarts=False,
                   gateBrowser=web["reference-account-page-entry.js"], managementBrowser="a"*64,
                   images={name: "1"*64 for name in ["gate", "management", "pool"]},
                   binaries={name: "2"*64 for name in ["gate-authority", "reference-service", "pool-adapter"]})
    return dict(format="bitaxe-m4-private-v1", network="regtest", externalAdmission=False, distribution=False,
                linux=runtime, sources=sources, build={"managementBuildRevision": sources[v.MANAGEMENT]["commit"],"managementBuildTime":"2026-12-27"},
                stagedPoolCommit=sources[v.POOL]["commit"], firmwareInventorySha256=v.digest(sums),
                gateWeb=web, managementWeb=dashboard, migrationTrees={
                    p.name: v.git(gate, "rev-parse", "HEAD:migrations/"+p.name) for p in (gate / "migrations").iterdir()
                })


class Candidate(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory()
        cls.root = Path(cls.directory.name)
        cls.pins = fixture(cls.root)
        cls.addClassCleanup(cls.directory.cleanup)

    def setUp(self):
        self.manifest = copy.deepcopy(self.pins)

    def check(self, runtime=None):
        return v.verify(self.manifest, self.root, self.root / "archive", runtime)

    def changed(self, rel):
        path = self.root / rel
        original = path.read_bytes()
        self.addCleanup(path.write_bytes, original)
        write(path, original + b"changed")

    def test_local_success_does_not_claim_runtime(self):
        self.assertEqual(self.check()["runtime"], "unchecked")

    def test_matching_runtime(self):
        self.assertEqual(self.check(self.pins["linux"])["runtime"], "matched")

    def test_changed_image(self):
        self.changed("archive/esp-miner.bin")
        with self.assertRaisesRegex(v.Mismatch, "esp-miner.bin"):
            self.check()

    def test_changed_browser(self):
        self.changed(v.GATE + "/dist/reference-page/reference-account-page-entry.js")
        with self.assertRaisesRegex(v.Mismatch, "reference-account-page"):
            self.check()

    def test_unexpected_dashboard_file(self):
        extra = self.root / v.MANAGEMENT / "dist/debug.js"
        self.addCleanup(extra.unlink)
        write(extra, "extra")
        with self.assertRaisesRegex(v.Mismatch, "inventory"):
            self.check()

    def test_dirty_checkout(self):
        self.changed(v.POOL + "/Cargo.lock")
        with self.assertRaisesRegex(v.Mismatch, "unclean"):
            self.check()

    def test_resolved_dependency_drift_even_with_matching_file_pin(self):
        lock = self.root / v.POOL / "Cargo.lock"
        original = lock.read_text()
        self.addCleanup(lock.write_text, original)
        write(lock, original.replace("#", "#bad", 1))
        with self.assertRaisesRegex(v.Mismatch, "lock resolution"):
            v.check_pool(lock.parent, self.pins["sources"]["p2poolv2-p1-port"]["commit"])

    def test_omitted_migration(self):
        del self.manifest["migrationTrees"]["pool_adapter"]
        with self.assertRaisesRegex(v.Mismatch, "migration set"):
            self.check()

    def test_different_role_image(self):
        report = copy.deepcopy(self.pins["linux"])
        report["images"]["management"] = "f"*64
        with self.assertRaisesRegex(v.Mismatch, "runtime inventory"):
            self.check(report)

    def test_live_settings_refused(self):
        for key, value in [("network", "mainnet"), ("mail", "ses"), ("renewalStarts", True),
                           ("enforcement", True), ("basisPoints", 150)]:
            with self.subTest(key=key), self.assertRaisesRegex(v.Mismatch, "runtime policy"):
                v.validate_runtime({**self.pins["linux"], key: value}, self.pins["linux"]["gateBrowser"])

    def test_missing_role(self):
        del self.manifest["linux"]["binaries"]["pool-adapter"]
        with self.assertRaisesRegex(v.Mismatch, "binary roles"):
            self.check()

    def test_duplicate_keys(self):
        with self.assertRaisesRegex(v.Mismatch, "duplicate"):
            json.loads('{"gate":"a","gate":"b"}', object_pairs_hook=v.unique)


if __name__ == "__main__":
    unittest.main()
