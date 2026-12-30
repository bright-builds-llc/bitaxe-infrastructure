// One measured hour of private delivery. Never backfill a missed observation.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { withPool } from "./live.mjs";
import { names, observation, splitCapture } from "./stream.mjs";

const hour = 3_600_000;

/** Check the exporter cadence, readback freshness and continuity on both clocks. */
export function checkReceipt(previous, receipt) {
    const { time, readAt, monotonic } = receipt;
    assert.ok(readAt >= time && readAt - time <= 35_000, "Stale readback");
    if (!previous) return;
    const interval = time - previous.time;
    assert.ok(interval >= 10_000 && interval <= 20_000, "Irregular source interval");
    for (const key of ["readAt", "monotonic"]) {
        const gap = receipt[key] - previous[key];
        assert.ok(gap > 0 && gap <= 35_000, "Interrupted readback");
    }
}

/** Require an actual hour on the source, operator wall clock and monotonic timer. */
export function complete(receipts) {
    return (
        receipts.length >= 241 &&
        ["time", "readAt", "monotonic"].every(
            (key) => receipts.at(-1)[key] - receipts[0][key] >= hour,
        )
    );
}

// The local collector publishes ordinary.json last. Capture one complete
// generation before invoking AWS so the next local write cannot race readback.
async function localFiles(directory, row) {
    const path = join(directory, "collector-regtest/snapshots");
    const live = join(path, "ordinary.json");
    for (let poll = 0; poll < 40; poll++) {
        if (existsSync(live)) {
            const end = JSON.parse(readFileSync(live, "utf8")).samples.at(-1);
            if (end.time === row.time) {
                assert.deepEqual(observation(end), row);
                return names.map((name) => readFileSync(join(path, name), "utf8"));
            }
        }
        await sleep(250);
    }
    throw Error("Local SQLite collector missed a reading");
}

/** Match each IAM reader response to the independently collected source. */
export function verifyDelivery(row, result, files, local) {
    const { time, accepted, difficulty } = row;
    assert.deepEqual(result, { stream: "retarget", time, accepted, difficulty, publication: "ok" });
    assert.deepEqual(Object.keys(files).sort(), [...names].sort());
    names.forEach((name, i) => {
        if (JSON.stringify(files[name]) !== local[i]) throw Error("Reader mismatch for " + name);
    });
}

async function measure({ root, invoke, save }, pool) {
    const rows = [];
    const receipts = [];
    const deadline = performance.now() + hour + 300_000;
    let files;
    while (!complete(receipts)) {
        if (
            pool.stopped() ||
            pool.child.exitCode !== null ||
            pool.child.signalCode ||
            performance.now() > deadline
        )
            throw Error("Local pool stopped or timed out");
        const row = await pool.read();
        const previous = rows.at(-1);
        if (!row || row.time === previous?.time) {
            await sleep(250);
            continue;
        }
        if (!previous) assert.equal(row.accepted, "0");
        else assert.equal(row.started, previous.started);
        const local = await localFiles(pool.directory, row);
        const result = invoke("Collect", "hour-write", {
            stream: "retarget",
            initial: !previous,
            live: true,
            rows: [row],
        });
        files = invoke("Read", "hour-read", { stream: "retarget" });
        const receipt = { time: row.time, readAt: Date.now(), monotonic: performance.now() };
        checkReceipt(receipts.at(-1), receipt);
        verifyDelivery(row, result, files, local);
        rows.push(row);
        receipts.push(receipt);
        save("receipts.json", receipts);
        save("rows.json", rows);
        if (rows.length % 20 === 1 || previous?.accepted !== row.accepted)
            console.log(
                `${rows.length} verified deliveries, accepted ${row.accepted}, work ${row.difficulty}.`,
            );
    }
    const end = files["ordinary.json"].samples.at(-1);
    assert.equal(end.accepted, "2");
    assert.equal(end.difficulty, "3");
    assert.equal(end.rate, splitCapture(rows).rate);
    assert.equal(end.rate, 0);
    assert.equal(end.shares, 2);
    assert.ok(end.trend > 0);
    save("hydrapool/finish-hour", true);
    await pool.exited;
    const proof = pool.proof();
    mkdirSync(join(root, "hour"), { mode: 0o700 });
    for (const name of names) save(join("hour", name), files[name]);
    save("hour/observations.json", rows);
    save("hour-summary.json", {
        observations: rows.length,
        first: receipts[0],
        last: receipts.at(-1),
        end,
        proof,
    });
    console.log(`Measured a continuous hour across ${rows.length} matching generations.`);
}

/** Use the same private pool and AWS functions as the live outage rehearsal. */
export async function runHour(options) {
    return withPool(options, ["scripts/p1/hour-pool"], (pool) => measure(options, pool));
}
