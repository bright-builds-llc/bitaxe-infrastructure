"""Offline checks for the public-only rehearsal transport."""
import hashlib
import io
import json
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import pack


class RehearsalBundle(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.directory = Path(self.tmp.name).resolve()

    def test_public_key_is_removed_before_validation(self):
        # Arrange
        page = self.directory / "page.json"
        page.write_text(json.dumps({"authorityTrust": {"trustedKeys": ["discard"]}}))
        public = b'{"authorityTrust":{"trustedKeys":[]}}'
        # Act
        with patch.object(pack, "PUBLIC", {"page.json": hashlib.sha256(public).hexdigest()}):
            inputs = dict(pack.public_inputs(self.directory))
        # Assert
        self.assertEqual(inputs, {"infra/.codex/preflight/page.json": public})

    def test_wrong_fixture_is_rejected(self):
        # Arrange
        (self.directory / "trust").mkdir()
        (self.directory / "trust/trust.json").write_bytes(b"unexpected")
        # Act and assert
        with self.assertRaisesRegex(ValueError, "Wrong public fixture"):
            list(pack.public_inputs(self.directory))

    def test_source_selection_never_walks_adjacent_files(self):
        # Arrange
        (self.directory / "guest").write_text("ok")
        (self.directory / ".env").write_text("excluded")
        # Act
        selected = dict(pack.selected(self.directory, {"": "guest"}))
        # Assert
        self.assertEqual(selected, {"guest": b"ok"})

    def test_links_are_not_sources(self):
        # Arrange
        (self.directory / "other").write_text("excluded")
        (self.directory / "guest").symlink_to("other")
        # Act and assert
        with self.assertRaisesRegex(ValueError, "Expected regular"):
            list(pack.selected(self.directory, {"": "guest"}))

    def test_transport_is_reproducible_and_does_not_serialize_local_ownership(self):
        # Arrange
        files = dict(pack.selected(pack.ROOT / "scripts", pack.FILES))
        # Act
        data = pack.bundle(files)
        # Assert
        self.assertEqual(data, pack.bundle(dict(reversed(list(files.items())))))
        with tarfile.open(fileobj=io.BytesIO(data)) as archive:
            self.assertEqual(archive.getnames(), sorted(files))
            for entry in archive:
                self.assertTrue(entry.isfile() and not entry.uname and not entry.gname)
                self.assertEqual(entry.mtime, 0)

    def test_operator_scripts_refuse_other_directories(self):
        for script in ("prepare", "launch", "cleanup"):
            with self.subTest(script=script):
                result = subprocess.run(
                    ["bash", str(pack.ROOT / "scripts/pilot" / script)],
                    cwd=self.directory, capture_output=True, check=False,
                )
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(list(self.directory.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
