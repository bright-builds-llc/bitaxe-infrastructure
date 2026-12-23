"""Offline tests. No discovery, network or physical serial transport."""

import base64
import importlib.util
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import esptool
from esptool.bin_image import ESP32S3FirmwareImage, ImageSegment

spec = importlib.util.spec_from_file_location("update", Path(__file__).with_name("update.py"))
u = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u)

MAC = "02:00:00:00:00:05"
OTHER = "02:00:00:00:00:06"
PORT = "/dev/cu.usbmodemFixture"
CURRENT = b"current" * 64
LIVE = dict(partition="ota_0", size=len(CURRENT), sha256=u.sha(CURRENT))


def fixture():
    """Return C partition bytes and confirmed OTA 0 with CRC from the Gate fixture."""
    code = """
    import { encodePartitionTable, KNOWN_PARTITION_TABLES } from "../../../bitaxe-turnstile-system/web/esp-partition-table.ts";
    import { otadataBooting } from "../../../bitaxe-turnstile-system/web/esp-otadata.ts";
    const ota = otadataBooting(new Uint8Array(8192).fill(255), "ota_0", 2);
    console.log(JSON.stringify([encodePartitionTable(KNOWN_PARTITION_TABLES.c),ota].map(b=>Buffer.from(b).toString("base64"))));
    """
    raw = u.subprocess.check_output(["bun", "--no-env-file", "--no-install", "-e", code],
                                    cwd=u.HERE, timeout=15)
    return tuple(base64.b64decode(v) for v in json.loads(raw))


TABLE, OTADATA = fixture()


def info():
    return dict(macAddr=MAC, boardVersion="205", ASICModel="BM1366", miningPaused=True,
                mineOnBoot=0, miningActivity="paused", hashRate=0, workReceived=0,
                fanrpm=3200, coreVoltageActual=0, power=1, voltage=5100,
                overheat_mode=0, isFirmwareUpdate=0, isPSRAMAvailable=1,
                otaButtonRequired=1, otaUnlockRemaining=0, runningPartition="ota_0")


def usb():
    return dict(IOObjectClass="IOUSBHostDevice", idVendor=0x303A, idProduct=0x1001,
                IORegistryEntryID=1, IOCalloutDevice=PORT, **{"USB Serial Number": MAC})


def build(path, commit="1" * 40):
    public = path / "public-trust"
    public.mkdir()
    capability = b'{"board":{"revision":"205"}}'
    trust = b'{"workLeaseAuthority":{"issuer":"isolated-regtest"}}'
    (public / "capability-205.json").write_bytes(capability)
    (public / "trust.json").write_bytes(trust)
    (path / "COMMIT").write_text(commit)
    (path / "esp-miner.elf").write_bytes(b"fixture")
    (path / "partition_table").mkdir()
    (path / "partition_table/partition-table.bin").write_bytes(TABLE)
    descriptor = bytearray(256)
    descriptor[:4] = b"\x32\x54\xcd\xab"
    descriptor[48:57] = b"esp-miner"
    descriptor[144:176] = bytes.fromhex(u.sha(b"fixture"))
    image = ESP32S3FirmwareImage()
    payload = bytes(descriptor) + u.PIN + commit.encode() + capability + trust
    image.segments = [ImageSegment(0x3C000020, payload)]
    app = image.save(None)
    (path / "esp-miner.bin").write_bytes(app)
    return app


class Device:
    def __init__(self):
        self.data = {u.TABLE: TABLE, u.OTA: OTADATA, u.SLOTS["ota_0"]: CURRENT}
        self.writes = []

    def read(self, address, length):
        return self.data[address][:length]

    def write(self, address, data):
        self.writes.append(address)
        if address == u.OTA + 4096:
            self.data[u.OTA] = self.data[u.OTA][:4096] + data
        else:
            self.data[address] = data


class Offline(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name)
        self.app = build(self.path)
        self.device = Device()
        self.expected = u.identity(MAC)

    def test_uses_only_registered_device(self):
        other = {**usb(), "IORegistryEntryID": 2, "USB Serial Number": OTHER,
                 "IOCalloutDevice": PORT + "2"}
        self.assertEqual(u.select_port([other, usb()], self.expected), PORT)

    def test_duplicate_device_refused(self):
        with self.assertRaises(ValueError):
            u.select_port([usb(), {**usb(), "IORegistryEntryID": 2}], self.expected)

    def test_registry_requires_private_mode(self):
        path = self.path / "registry"
        path.write_text(json.dumps({"schema": "bitaxe-board-registry-v1",
                                    "boards": [{"board": "205", "base_mac_sha256": self.expected}]}))
        path.chmod(0o644)
        with self.assertRaises(ValueError):
            u.registry(path, "205")

    def test_rejects_a_board_that_can_resume_mining(self):
        with self.assertRaises(ValueError):
            u.validate_idle({**info(), "mineOnBoot": 1}, "205", self.expected)

    def test_rejects_wrong_physical_mac(self):
        chip = SimpleNamespace(CHIP_NAME="ESP32-S3", secure_download_mode=False,
                               read_mac=lambda: bytes.fromhex(OTHER.replace(":", "")))
        with self.assertRaises(ValueError):
            u.check_chip(chip, self.expected)

    def test_previously_rolled_back_ultra_build_refused_even_with_matching_digest(self):
        # Arrange
        archive = self.path / "failed"
        archive.mkdir()
        app = build(archive, u.BAD_ULTRA_REVISION)
        # Act and Assert
        with self.assertRaisesRegex(ValueError, "known failed Ultra"):
            u.candidate(archive, u.sha(app), "205")

    def test_wrong_image_digest_refused(self):
        with self.assertRaises(ValueError):
            u.candidate(self.path, "0" * 64, "205")

    def test_corrupted_image_trailer_refused(self):
        with self.assertRaises(ValueError):
            u.validate_image(esptool, self.app[:-1] + bytes([self.app[-1] ^ 1]))

    def test_default_preflight_never_enters_rom(self):
        options = SimpleNamespace(board="205", archive=self.path, sha256=u.sha(self.app),
                                  registry=None, apply=False)
        with patch.dict(u.os.environ, BITAXE_LOCAL_IP="10.0.0.10"), patch.object(u.sys, "platform", "darwin"), \
                patch.object(u, "registry", return_value=self.expected), patch.object(u, "idle_port", return_value=PORT), \
                patch.object(u, "baseline", return_value=(LIVE, [])), patch.object(u, "apply") as action:
            u.main(options, esptool)
            action.assert_not_called()

    def test_app_then_only_one_selector_written(self):
        selected = u.install(self.device, self.app, TABLE, LIVE)
        self.assertEqual(selected, "ota_1")
        self.assertEqual(self.device.writes, [u.SLOTS["ota_1"], u.OTA + 4096])
        self.assertEqual(self.device.data[u.OTA][:4096], OTADATA[:4096])

    def test_failed_readback_cannot_activate(self):
        read = self.device.read
        self.device.read = lambda a, n: b"" if a == u.SLOTS["ota_1"] else read(a, n)
        with self.assertRaises(ValueError):
            u.install(self.device, self.app, TABLE, LIVE)
        self.assertEqual(self.device.writes, [u.SLOTS["ota_1"]])

    def test_wrong_active_digest_writes_nothing(self):
        with self.assertRaises(ValueError):
            u.install(self.device, self.app, TABLE, {**LIVE, "sha256": "0" * 64})
        self.assertEqual(self.device.writes, [])

    def test_unknown_physical_layout_writes_nothing(self):
        self.device.data[u.TABLE] = bytes(len(TABLE))
        with self.assertRaises(ValueError):
            u.install(self.device, self.app, TABLE, LIVE)
        self.assertFalse(self.device.writes)


if __name__ == "__main__":
    unittest.main()
