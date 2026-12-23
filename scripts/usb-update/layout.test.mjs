import { test } from "bun:test";
import assert from "node:assert/strict";
import {
  encodePartitionTable,
  KNOWN_PARTITION_TABLES,
} from "../../../bitaxe-turnstile-system/web/esp-partition-table.ts";
import {
  otadataBooting,
  selectedBootSlot,
  OTA_IMAGE_STATE as state,
  OTADATA_BYTES,
} from "../../../bitaxe-turnstile-system/web/esp-otadata.ts";
import { plan } from "./layout.mjs";

const table = encodePartitionTable(KNOWN_PARTITION_TABLES.c);
const erased = new Uint8Array(OTADATA_BYTES).fill(255);
const active = otadataBooting(erased, "ota_0", state.valid);

for (const current of ["ota_0", "ota_1"]) {
  test("preserves " + current + " and switches only the inactive selector", () => {
    // Arrange
    const old = otadataBooting(active, current, state.valid);
    const expected = current === "ota_0" ? "ota_1" : "ota_0";
    // Act
    const choice = plan(table, old, current);
    const trial = old.slice();
    trial.set(Buffer.from(choice.sector, "base64"), choice.selectOffset - 0xf10000);
    // Assert
    const next = selectedBootSlot(trial);
    assert.equal(choice.target, expected);
    assert.equal(next.slot, expected);
    assert.equal(next.state, state.new);
    assert.notEqual(next.sector, selectedBootSlot(old).sector);
    new DataView(trial.buffer).setUint32(next.sector * 4096 + 24, state.aborted, true);
    assert.equal(selectedBootSlot(trial).slot, current);
  });
}

for (const bad of ["new", "pendingVerify", "invalid", "aborted", "undefined"]) {
  test("rejects " + bad + " OTA state", () => {
    const raw = otadataBooting(active, "ota_0", state[bad]);
    assert.throws(() => plan(table, raw, "ota_0"));
  });
}

test("rejects a corrupted inactive entry", () => {
  const raw = active.slice();
  raw[4096] = 0;
  assert.throws(() => plan(table, raw, "ota_0"));
});

test("rejects contradictory application and boot records", () => {
  assert.throws(() => plan(table, active, "ota_1"));
});

test("rejects duplicate sequence numbers", () => {
  const raw = active.slice();
  raw.set(active.slice(0, 4096), 4096);
  assert.throws(() => plan(table, raw, "ota_0"));
});

test("rejects a factory starting point", () => {
  assert.throws(() => plan(table, erased, "factory"));
});

test("rejects the upstream table even though it has OTA slots", () => {
  assert.throws(() => plan(encodePartitionTable(KNOWN_PARTITION_TABLES.upstream), active, "ota_0"));
});
