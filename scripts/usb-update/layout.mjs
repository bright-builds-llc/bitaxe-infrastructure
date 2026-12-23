// Only table and otadata bytes cross this boundary. Never pass NVS or firmware data.
import {
  classifyPartitionTable,
  partitionLayout,
} from "../../../bitaxe-turnstile-system/web/esp-partition-table.ts";
import {
  selectedBootSlot,
  otadataBooting,
  OTA_IMAGE_STATE,
  OTADATA_SECTOR_BYTES,
  OTADATA_BYTES,
} from "../../../bitaxe-turnstile-system/web/esp-otadata.ts";
import { espCrc32Le } from "../../../bitaxe-turnstile-system/web/esp-flash-digests.ts";

function requireValue(predicate) {
  if (!predicate) throw new Error("Unrecognized or unsafe boot metadata");
}

/** Only advance from one confirmed, bootable OTA application to its opposite slot. */
export function plan(table, raw, running) {
  requireValue(classifyPartitionTable(table) === "c");
  const layout = partitionLayout("c");
  requireValue(raw.byteLength === OTADATA_BYTES);
  const bytes = new Uint8Array(raw);
  const sequences = new Set();
  for (const offset of [0, OTADATA_SECTOR_BYTES]) {
    const data = bytes.subarray(offset, offset + OTADATA_SECTOR_BYTES);
    if (data.every((byte) => byte === 255)) continue;
    const view = new DataView(data.buffer, data.byteOffset, data.length);
    const seq = view.getUint32(0, true);
    // Reject ambiguous, wrapped or pathological sequences before the IDF next-sequence loop.
    requireValue(seq > 0 && seq < 1_000_000 && !sequences.has(seq));
    sequences.add(seq);
    requireValue(view.getUint32(28, true) === espCrc32Le(0xffffffff, data.subarray(0, 4)));
    requireValue(view.getUint32(24, true) === OTA_IMAGE_STATE.valid);
    requireValue(data.subarray(32).every((byte) => byte === 255));
  }
  const old = selectedBootSlot(bytes);
  requireValue(old.slot !== "factory" && old.slot === running && old.state === OTA_IMAGE_STATE.valid);
  const next = old.slot === "ota_0" ? "ota_1" : "ota_0";
  const updated = otadataBooting(bytes, next, OTA_IMAGE_STATE.new);
  const trial = selectedBootSlot(updated);
  requireValue(trial.slot === next && trial.state === OTA_IMAGE_STATE.new && trial.sector !== old.sector);
  const at = trial.sector * OTADATA_SECTOR_BYTES;
  return {
    target: next,
    activeOffset: layout[old.slot].offset,
    targetOffset: layout[next].offset,
    selectOffset: layout.otadata.offset + at,
    sector: Buffer.from(updated.subarray(at, at + OTADATA_SECTOR_BYTES)).toString("base64"),
  };
}

if (import.meta.main) {
  const { table, ota, running } = JSON.parse(await Bun.stdin.text());
  const decoded = Buffer.from(table, "base64");
  const result = ota === undefined
    ? { recognized: classifyPartitionTable(decoded) === "c" }
    : plan(decoded, Buffer.from(ota, "base64"), running);
  process.stdout.write(JSON.stringify(result));
}
