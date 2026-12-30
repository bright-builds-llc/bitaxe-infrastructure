// Separate from both live sessions. Exercise a full retention window on disk.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { statSync } from "node:fs";
import { performance } from "node:perf_hooks";

const [, , source, dir] = process.argv;
const { openOrdinaryHistory } = await import(pathToFileURL(resolve(source, "history.mjs")));
const { publish } = await import(pathToFileURL(resolve(source, "publish.mjs")));
const path = join(dir, "fixture.sqlite");
const snapshots = join(dir, "fixture");
const last = Date.now();
const total = 40320 + 240;
const started = last - total * 15_000;
const init = performance.now();
const store = openOrdinaryHistory(path, "regtest");
const times = [];
try {
    for (let i = 0; i <= total; i++) {
        const time = started + i * 15_000;
        const before = performance.now();
        store.append(
            {
                version: 1,
                network: "regtest",
                profile: "ordinary-solo",
                instance: "0".repeat(32),
                minimum: "512",
                initial: "4096",
                maximum: "16384",
                started,
                time,
                lastShare: i ? time : 0,
                accepted: String(i * 10000),
                difficulty: String(i * 10000 * 4096),
                best: i ? "32768" : "0",
            },
            time,
        );
        if (i >= 40320) {
            publish(store, snapshots);
            times.push(performance.now() - before);
        }
    }
} finally {
    store.close();
}
const db = new DatabaseSync(path, { readOnly: true });
const row = db
    .prepare("SELECT count(*) AS n, min(time) AS oldest, max(time) AS newest FROM ordinary")
    .get();
assert.equal(row.n, 40321);
assert.equal(row.newest - row.oldest, 7 * 86400000);
assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
db.close();
const bytes = statSync(path).size;
const reopened = openOrdinaryHistory(path, "regtest");
try {
    const sample = reopened.snapshot().samples.at(-1);
    assert.equal(sample.time, last);
    assert.equal(sample.shares, 240 * 10000);
    assert.equal(sample.trend, (2 ** 32 * 4096 * 10000) / 15);
    assert.equal(sample.rate, sample.trend);
    assert.ok(reopened.history("7D").points.length >= 360);
} finally {
    reopened.close();
}
times.sort((a, b) => a - b);
console.log(
    JSON.stringify({
        fixtureRows: total + 1,
        retained: row.n,
        bytes,
        measuredWrites: times.length,
        p95Ms: Math.ceil(times[Math.floor(times.length * 0.95)]),
        maxMs: Math.ceil(times.at(-1)),
        elapsedMs: Math.ceil(performance.now() - init),
    }),
);
