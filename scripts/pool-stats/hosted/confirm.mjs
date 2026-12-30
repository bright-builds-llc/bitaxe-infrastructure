// Independent operator replay from the original six source fields. No live writes.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { replay, names } from "../stream.mjs";
import { checkReceipt, complete } from "../hour.mjs";

const [, , work, stage] = process.argv;
const load = (name) => JSON.parse(readFileSync(join(work, name + ".json")));
const { rows, receipts, proof, capacity } = load(stage);
assert.ok(["outage", "hour"].includes(stage));
assert.equal(proof.network, "regtest");
assert.deepEqual(proof.assignments, [2, 1]);
assert.deepEqual(proof.work, [0, 2, 3]);
assert.deepEqual(proof.heights, [133, 134]);
assert.equal(proof.sessions, 1);
assert.equal(capacity.retained, 40321);
assert.equal(rows.length, receipts.length);
const source = join(work, "build-src/scripts/stats/history.mjs");
const { openOrdinaryHistory } = await import(pathToFileURL(source));
const store = openOrdinaryHistory(":memory:", "regtest");
const accepted = [];
for (const [i, row] of rows.entries()) {
    const r = receipts[i];
    assert.equal(row.time, r.source);
    if (row.accepted !== rows[i - 1]?.accepted) accepted.push([row.accepted, row.difficulty]);
    assert.equal(row.started, rows[0].started);
    replay(store, { stream: "retarget", rows: [row] });
}
assert.deepEqual(accepted, [
    ["0", "0"],
    ["1", "2"],
    ["2", "3"],
]);
const host = receipts.map((r) => ({ time: r.source, readAt: r.at, monotonic: r.monotonic }));
host.forEach((r, i) => checkReceipt(host[i - 1], r));
const expected = { "ordinary.json": store.snapshot() };
for (const range of ["1H", "6H", "24H", "7D"]) expected[range + ".json"] = store.history(range);
store.close();
let files;
if (stage === "outage") {
    const prior = load("prior");
    const stable = load("during");
    const recovered = load("recovered");
    const first = receipts.findIndex((r) => !r.published);
    assert.ok(first > 0 && receipts.slice(first, -1).every((r) => !r.published));
    assert.ok(receipts.at(-1).published);
    assert.ok(receipts[first].at < rows.find((r) => r.accepted === "1").lastShare);
    assert.equal(prior.receipt.sha256, receipts[first - 1].sha256);
    assert.equal(stable.receipt.sha256, prior.receipt.sha256);
    assert.equal(recovered.receipt.sha256, receipts.at(-1).sha256);
    assert.equal(stable.files["ordinary.json"].samples.at(-1).accepted, "0");
    assert.equal(stable.files["ordinary.json"].samples.at(-1).time, receipts[first - 1].source);
    files = recovered.files;
} else {
    assert.ok(complete(host));
    assert.equal(rows.length, 243);
    assert.ok(receipts.every((r) => r.published));
    const { receipts: reads, hits } = load("edge-receipts");
    assert.equal(receipts.length, reads.length);
    assert.ok(hits > 0 && complete(reads));
    for (const [i, read] of reads.entries()) {
        checkReceipt(reads[i - 1], read);
        assert.equal(read.time, receipts[i].source);
        assert.equal(read.sha256, receipts[i].sha256);
    }
    files = load("hour-edge");
    const end = files["ordinary.json"].samples.at(-1);
    assert.equal(end.rate, 0);
    assert.equal(end.shares, 2);
    assert.ok(end.trend > 0);
}
// SQLite rows have null prototypes. Compare the serialized JSON contract.
assert.deepEqual(files, JSON.parse(JSON.stringify(expected)));
const folder = join(work, stage + "-capture");
mkdirSync(folder, { recursive: true, mode: 0o700 });
for (const file of names)
    writeFileSync(join(folder, file), JSON.stringify(files[file]), { mode: 0o600 });
if (stage === "hour")
    writeFileSync(join(folder, "observations.json"), JSON.stringify(rows), { mode: 0o600 });
console.log(
    "Confirmed " +
        rows.length +
        " source observations, " +
        receipts.filter((r) => !r.published).length +
        " denied writes and five matching final projections.",
);
