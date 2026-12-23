"""Operator-run, app-only ESP32-S3 USB update for a supervised paused regtest miner."""

import argparse
import base64
import hashlib
import http.client
import ipaddress
import json
import os
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
import plistlib
import re
import stat
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
APP_SIZE = 0x400000
TABLE = 0x8000
OTA = 0xF10000
SLOTS = {"ota_0": 0x710000, "ota_1": 0xB10000}
MODELS = {"205": "BM1366", "601": "BM1370"}
BAD_ULTRA_REVISION = "b3b18c886fca86c659cad00be37856184e01c4a1"
PIN = b"regtest.bitaxe.brightbuildsllc.us\0"
STAGE = "preflight"
OUTPUT = sys.stderr


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def stage(name):
    global STAGE
    STAGE = name
    print(name, file=OUTPUT, flush=True)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def identity(mac):
    require(isinstance(mac, str) and re.fullmatch(r"([\da-fA-F]{2}:){5}[\da-fA-F]{2}", mac),
            "bad MAC format")
    return sha(("bitaxe-board-base-mac-v1\n" + mac.lower()).encode("ascii"))


def registry(path, board):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)) as f:
        meta = os.fstat(f.fileno())
        require(stat.S_ISREG(meta.st_mode) and stat.S_IMODE(meta.st_mode) == 0o600
                and meta.st_uid == os.getuid() and meta.st_size < 65536, "private registry required")
        record = json.load(f)
    require(record["schema"] == "bitaxe-board-registry-v1", "unknown registry")
    rows = record["boards"]
    keys = [entry["base_mac_sha256"] for entry in rows]
    require(len(set(keys)) == len(keys) and all(re.fullmatch("[a-f0-9]{64}", k) for k in keys),
            "invalid registry entry")
    matches = [entry["base_mac_sha256"] for entry in rows if entry["board"] == board]
    require(len(matches) == 1, "expected exactly one registered board of this type")
    return matches[0]


def walk(node):
    yield node
    for child in node.get("IORegistryEntryChildren", []):
        yield from walk(child)


def select_port(roots, expected):
    devices = {}
    for root in roots:
        for d in walk(root):
            if (d.get("IOObjectClass") != "IOUSBHostDevice" or d.get("idVendor") != 0x303A
                    or d.get("idProduct") != 0x1001):
                continue
            if identity(d.get("USB Serial Number")) != expected:
                continue
            ports = [p["IOCalloutDevice"] for p in walk(d) if "IOCalloutDevice" in p]
            require(len(ports) == 1 and re.fullmatch("/dev/cu[.]usbmodem[A-Za-z0-9_-]+", ports[0]),
                    "ambiguous serial path")
            devices[d["IORegistryEntryID"]] = ports[0]
    require(len(devices) == 1, "expected one matching USB enumeration")
    return next(iter(devices.values()))


def idle_port(expected):
    tree = subprocess.check_output(["/usr/sbin/ioreg", "-a", "-l", "-r", "-c", "IOUSBHostDevice"],
                                   stderr=subprocess.PIPE, timeout=10)
    port = select_port(plistlib.loads(tree), expected)
    proc = subprocess.run(["/usr/sbin/lsof", "-nP", "-Fpc", port, port.replace("/cu.", "/tty.")],
                          capture_output=True, timeout=10)
    require(proc.returncode == 1 and not proc.stdout and not proc.stderr, "serial port busy or uncertain")
    return port


def get(ip, suffix):
    conn = http.client.HTTPConnection(ip, timeout=6)
    try:
        conn.request("GET", "/api/system/" + suffix, headers={"Connection": "close"})
        response = conn.getresponse()
        require(response.status == 200, "AxeOS request failed")
        body = response.read(131073)
        require(len(body) <= 131072, "oversized response")
        return json.loads(body)
    finally:
        conn.close()


def validate_idle(info, board, expected):
    require(identity(info["macAddr"]) == expected and info["boardVersion"] == board
            and info["ASICModel"] == MODELS[board], "device identity mismatch")
    require(info["mineOnBoot"] == 0 and info["miningPaused"] is True
            and info["miningActivity"] == "paused" and info["hashRate"] == 0
            and info["workReceived"] == 0 and 0 <= info["coreVoltageActual"] < 100,
            "device must be paused with boot mining disabled")
    require(info["fanrpm"] > 0 and 4500 <= info["voltage"] <= 5500 and 0 < info["power"] < 10
            and not info.get("hardware_fault") and not info["overheat_mode"]
            and not info["isFirmwareUpdate"] and info["isPSRAMAvailable"]
            and info["otaButtonRequired"] == 1 and info["otaUnlockRemaining"] == 0,
            "unsafe or busy device")
    require(info["runningPartition"] in SLOTS, "confirmed OTA slot required")


def baseline(ip, board, expected):
    status = get(ip, "info")
    validate_idle(status, board, expected)
    live = get(ip, "firmware/checksum")
    require(live["partition"] == status["runningPartition"] and live["version"] == status["version"]
            and 256 < live["size"] <= APP_SIZE and re.fullmatch("[a-f0-9]{64}", live["sha256"]),
            "running descriptor mismatch")
    # Compare only the values already returned by AxeOS. Never read NVS or persist this data.
    settings = [status[k] for k in ("frequency", "coreVoltage", "autofanspeed", "mineOnBoot",
                                    "stratumURL", "stratumPort", "stratumUser",
                                    "fallbackStratumURL", "fallbackStratumPort", "fallbackStratumUser")]
    return live, settings


def candidate(archive, digest, board):
    image = (archive / "esp-miner.bin").read_bytes()
    require(256 < len(image) <= APP_SIZE and sha(image) == digest, "unexpected candidate digest or size")
    require(image[0] == 0xE9 and image[12:14] == b"\x09\0" and image[32:36] == b"\x32\x54\xcd\xab"
            and image[80:112].split(b"\0")[0] == b"esp-miner", "expected ESP-Miner S3 application")
    require(image[176:208].hex() == sha((archive / "esp-miner.elf").read_bytes()), "ELF mismatch")
    commit = (archive / "COMMIT").read_text().strip()
    require(re.fullmatch("[0-9a-f]{40}", commit) and commit.encode() in image
            and b"dirty" not in image[48:80] and PIN in image, "regtest build identity missing")
    # The 205 rolled back after Gate startup failed on this revision, even though Gamma booted.
    require(board != "205" or BAD_ULTRA_REVISION.encode() not in image,
            "known failed Ultra 205 candidate")
    public = archive / "public-trust"
    trust = (public / "trust.json").read_bytes()
    capability = (public / f"capability-{board}.json").read_bytes()
    require(trust in image and capability in image
            and json.loads(trust)["workLeaseAuthority"]["issuer"] == "isolated-regtest"
            and json.loads(capability)["board"]["revision"] == board, "wrong deployment or board")
    return image


def plan(table, ota, running):
    payload = {"table": base64.b64encode(table).decode(), "ota": base64.b64encode(ota).decode(),
               "running": running}
    output = subprocess.run(["bun", "--no-env-file", "--no-install", str(HERE / "layout.mjs")],
                            input=json.dumps(payload), capture_output=True, text=True, check=True,
                            cwd=HERE, timeout=15)
    result = json.loads(output.stdout)
    sector = base64.b64decode(result["sector"], validate=True)
    target = result["target"]
    where = result["selectOffset"]
    require(len(sector) == 4096 and where in (OTA, OTA + 4096) and target in SLOTS and target != running
            and result["activeOffset"] == SLOTS[running] and result["targetOffset"] == SLOTS[target],
            "invalid activation plan")
    return target, where, sector


def install(device, image, table, live):
    """Read and verify through a single admitted connection. Never erase or change the running slot."""
    stage("checking physical layout")
    require(device.read(TABLE, 0xC00) == table, "installed table differs")
    raw = device.read(OTA, 8192)
    running = live["partition"]
    target, where, sector = plan(table, raw, running)
    require(sha(device.read(SLOTS[running], live["size"])) == live["sha256"], "active image mismatch")
    stage("writing inactive application")
    device.write(SLOTS[target], image)
    stage("verifying application")
    require(device.read(SLOTS[target], len(image)) == image, "application verification failed")
    require(device.read(OTA, 8192) == raw, "boot selection changed")
    stage("selecting verified trial")
    device.write(where, sector)
    stage("checking boot selection")
    expected = bytearray(raw)
    expected[where - OTA:where - OTA + 4096] = sector
    require(device.read(OTA, 8192) == expected, "selection readback failed")
    return target


def check_chip(esp, expected):
    require(esp.CHIP_NAME == "ESP32-S3" and not esp.secure_download_mode,
            "unsupported ROM or download mode")
    require(identity(bytes(esp.read_mac()).hex(":")) == expected, "ROM base MAC mismatch")
    require(not esp.get_secure_boot_enabled() and not esp.get_flash_encryption_enabled(),
            "protected device requires its normal provisioning process")


class Session:
    """Constrain the loader to the one USB device selected before reset."""

    def __init__(self, tool, esp, expected):
        self.tool, self.esp, self.expected = tool, esp, expected
        # esptool 5.7 retries serial disconnects by reopening a port without re-verifying MAC.
        self.esp.WRITE_FLASH_ATTEMPTS = 1

    def read(self, offset, length):
        data = self.esp.read_flash(offset, length)
        require(len(data) == length, "incomplete read")
        return data

    def write(self, offset, data):
        check_chip(self.esp, self.expected)
        require(self.esp.IS_STUB and self.esp.WRITE_FLASH_ATTEMPTS == 1, "unexpected loader")
        self.tool.write_flash(self.esp, [(offset, data)], compress=True, no_progress=True)


def validate_image(tool, data):
    image = tool.bin_image.LoadFirmwareImage("esp32s3", data)
    require(image.chip_id == 9 and image.append_digest and image.calc_digest == image.stored_digest
            and image.data_length + 32 == len(data) and image.checksum == image.calculate_checksum(),
            "invalid S3 image checksum or trailing data")
    return image


def apply(tool, port, expected, image, table, live):
    stage("requesting automatic USB Serial/JTAG ROM entry")
    with tool.detect_chip(port=port, connect_mode="usb-reset", connect_attempts=1) as rom:
        stage("matching ROM base MAC and security state")
        require(not rom.IS_STUB and rom.uses_usb_jtag_serial(), "unexpected loader or transport")
        check_chip(rom, expected)
        description = validate_image(tool, image)
        # write_flash() otherwise treats incompatible app revisions as a warning.
        require(tool.cmds._get_image_incompatibility(rom, description, None) is None,
                "unsupported chip revision")
        esp = tool.run_stub(rom)
        require(esp.IS_STUB, "stub unavailable")
        check_chip(esp, expected)
        tool.attach_flash(esp)
        require(tool.detect_flash_size(esp) == "16MB", "unexpected flash capacity")
        target = install(Session(tool, esp, expected), image, table, live)
        stage("trial selected, resetting once")
        tool.reset_chip(esp)
    return target


def verify_boot(ip, board, expected, target, digest, settings):
    stage("waiting for paused, verified startup")
    deadline = time.monotonic() + 210
    while time.monotonic() < deadline:
        time.sleep(4)
        try:
            status = get(ip, "info")
        except (OSError, http.client.HTTPException):
            continue
        validate_idle(status, board, expected)
        require(status["runningPartition"] == target, "different slot booted")
        if status["uptimeSeconds"] >= 125:
            live, observed = baseline(ip, board, expected)
            require(live["sha256"] == digest and live["partition"] == target
                    and settings == observed, "post-boot mismatch")
            idle_port(expected)
            return
    raise TimeoutError("startup unconfirmed")


def main(options, esptool):
    require(sys.platform == "darwin" and esptool.__version__ == "5.7.0", "requires macOS and esptool 5.7.0")
    address = ipaddress.IPv4Address(os.environ["BITAXE_LOCAL_IP"])
    require(any(address in ipaddress.ip_network(net) for net in
                ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")), "private IPv4 required")
    ip = str(address)
    expected = registry(options.registry, options.board)
    image = candidate(options.archive, options.sha256, options.board)
    table = (options.archive / "partition_table/partition-table.bin").read_bytes()
    require(sha(table) == "1b83e93c29e6244fbfc04a717fd85f6aaf286302fea765f5e732235ebd3007f2",
            "unrecognized candidate partition table")
    # Validate the Gate helper and actual table before changing the USB device state.
    smoke = subprocess.run(["bun", "--no-env-file", "--no-install", str(HERE / "layout.mjs")],
                           input=json.dumps({"table": base64.b64encode(table).decode()}), text=True,
                           check=True, capture_output=True, cwd=HERE, timeout=15)
    require(json.loads(smoke.stdout) == {"recognized": True}, "Gate layout check failed")
    validate_image(esptool, image)
    stage("matching registered USB and paused AxeOS")
    port = idle_port(expected)
    live, settings = baseline(ip, options.board, expected)
    require(live["sha256"] != options.sha256, "candidate already running")
    if not options.apply:
        stage("preflight passed, no reset or write; physical ROM layout remains unchecked")
        return
    require(idle_port(expected) == port, "port changed")
    target = apply(esptool, port, expected, image, table, live)
    verify_boot(ip, options.board, expected, target, options.sha256, settings)
    stage("candidate digest, slot, paused state and selected settings verified beyond startup window")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--board", required=True, choices=MODELS)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--sha256", required=True, help="exact approved application digest")
    parser.add_argument("--registry", type=Path, default=HERE.parents[2] / "bitaxe-esp-miner/boards.local.json")
    parser.add_argument("--apply", action="store_true", help="allow USB reset, inactive app write and trial selection")
    options = parser.parse_args()
    os.umask(0o077)
    try:
        with open(os.devnull, "w") as silent, redirect_stdout(silent), redirect_stderr(silent):
            import esptool
            main(options, esptool)
    except (Exception, KeyboardInterrupt) as error:
        # Keep raw driver exceptions, addresses, serial names and credentials out of shared evidence.
        print(f"Stopped during {STAGE} ({type(error).__name__}). Inspect state before retrying.", file=sys.stderr)
        sys.exit(1)
