# Supervised USB application update

This macOS operator tool targets one registered Gamma 601 or Ultra 205 running the fork's **confirmed OTA** application. It uses the ESP32-S3 native USB Serial/JTAG automatic ROM reset and an inactive OTA app slot. The normal HTTP updater still requires the BOOT button. This tool never changes the OTA security setting, installs a bootloader or sends a Gate command.

**Hardware status.** Supervised automatic USB updates have passed on one registered Gamma 601 and one Ultra 205. On both boards the clock-fix application `29d40bce` was written to the inactive slot, read back and verified after startup. These results apply to the tested hardware and layouts only. Keep an operator present and have a recovery plan. Keep power and cooling stable throughout. Do not disconnect USB or power during writes.

## Prerequisites

- ESP-IDF v6.1 Python environment with esptool 5.7.0, Bun and the sibling Gate checkout. The planner imports the Gate's existing TypeScript helpers. Use a reviewed, clean version of those helpers.
- A private mode 0600 board registry from the sibling Rust checkout. The tool matches its registered base MAC digest to USB metadata, AxeOS and then the ROM. Provide the selected device's trusted local IPv4 address privately through `BITAXE_LOCAL_IP`. AxeOS must support read-only status and checksum without credentials.
- An independently reviewed [isolated regtest archive](../preflight/README.md), its explicit approved application SHA-256 and device-specific recovery instructions. A checksum alone cannot authorize firmware. Review the source and confirm the trust inputs, signed capability and build provenance before supplying the digest. Do not use a live deployment image. The previously failed Ultra build `b3b18c886fca86c659cad00be37856184e01c4a1` is refused on that board.
- Confirm the bootloader supports rollback. The tool checks the valid OTA record but cannot establish how an unknown bootloader was built. Close all Gate sessions and serial monitors. Require a paused miner, boot mining disabled, inactive work and healthy cooling. Keep both saved pool destinations isolated from live work. Neither saved settings nor the device identity are rewritten by the installer.

## Operator sequence

From the infrastructure root, use the provisioned IDF Python. Set the private variables locally. Omit identifiers from shared logs. The commands below assume Bash.

```bash
set -euo pipefail
source ~/esp/v6.1/esp-idf/export.sh
args=(--board "${BOARD:?601 or 205}" --archive "${ARCHIVE:?reviewed archive}" --sha256 "${APP_SHA256:?approved app digest}")
export BITAXE_LOCAL_IP
python -IB scripts/usb-update/update.py "${args[@]}"
```

The default preflight reads local metadata and queries AxeOS. It does not open USB, reset the miner or inspect physical flash. If it passes, review the intended board and image. Only then, when authorized to reset and write that one board, invoke the separate command.

```bash
python -IB scripts/usb-update/update.py "${args[@]}" --apply
```

An application-only update still needs one boot-selection record. The tool checks the physical C partition table, ROM chip, flash capacity, security state and active app bytes. It refuses a factory starting point, ambiguous or non-VALID records, protected flash and unexpected layouts. It verifies the full inactive app by readback before changing **one** inactive 4 KiB otadata sector to NEW. The selected application, its selector, factory, partition table, NVS and bootloader are outside the write set.

After resetting into the trial, the tool checks for a paused application on the intended slot, exact digest, matching registry identity and selected AxeOS settings beyond 125 seconds. Check the current boot's log for a successful mark-valid result before calling the board accepted. Firmware startup itself can update NVS. The installer does not verify every private setting or copy NVS.

## Failure handling

Stop on any mismatch, timeout, lost connection or ambiguous result. No automatic reflash. A failure before ROM entry leaves the miner running. A failure in ROM can leave it in download mode. A failed upload can leave the inactive slot incomplete. A failure during selector write or reset leaves activation uncertain. An unavailable HTTP response after reset does not establish whether the write occurred. Inspect the actual state with the owner before a further reset, another attempt or separately approved recovery. Keep recovery materials until the exact running image and preserved identity have been checked.

## Offline tests

These commands use synthetic identities and images only. The Python tests require the same esptool version and the Bun tests use the sibling Gate checkout. Neither test suite enumerates USB devices or sends HTTP traffic.

```bash
bun --no-env-file --no-install test ./scripts/usb-update/layout.test.mjs
python -IB scripts/usb-update/test_update.py
```
