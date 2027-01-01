import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { compareDay } from "./compare-day.mjs";

// Deterministic arithmetic fixture only. Independently derive each value by interval index.
const started = 1700000000000;
const interval = 15000;
const baseline = 2n ** 54n;
const now = started + 86400000 + 3000;
const group = { network: "mainnet", mode: "ordinary-solo" };
function work(i) {
    return Math.ceil(i / 2) * 2 + Math.floor(i / 2);
}
function rate(i, n) {
    if (i < n) return null;
    return ((work(i) - work(i - n)) * 2 ** 32) / (n * 15);
}
function fixture() {
    const rows = [],
        writes = [],
        reads = [];
    for (let i = 0; i <= 5760; i++) {
        const time = started + i * interval;
        const row = {
            time,
            started,
            lastShare: time,
            accepted: String(baseline + BigInt(i)),
            difficulty: String(baseline + BigInt(work(i))),
            best: "4",
        };
        const sample = {
            ...row,
            rate: rate(i, 20),
            trend: rate(i, 240),
            shares: i < 240 ? null : 240,
        };
        const sha256 = createHash("sha256").update(JSON.stringify(sample)).digest("hex");
        rows.push(row);
        writes.push({
            source: time,
            at: time + 100,
            monotonic: i * interval,
            published: true,
            sha256,
        });
        reads.push({ time, readAt: time + 200, monotonic: i * interval, sha256, sample });
    }
    return [
        { ...group, rows, receipts: writes },
        { ...group, receipts: reads },
    ];
}

test("compare a fixture day across difficulty changes and exact large counters", () => {
    const [source, edge] = fixture();
    const result = compareDay(source, edge, now);
    assert.deepEqual(result, {
        ...group,
        observations: 5761,
        elapsedMs: 86400000,
        acceptedDelta: "5760",
        assignedWorkDelta: "8640",
        maxAgeMs: 200,
    });
});

for (const [issue, change, reason] of [
    ["failed final read", (_, e) => (e.invalidated = true), /Interrupted/],
    ["regtest label", (s) => (s.network = "regtest"), /mainnet/],
    ["strict pool", (_, e) => (e.mode = "strict"), /mainnet/],
    ["missing edge reading", (_, e) => e.receipts.splice(5, 1), /Missing/],
    ["process restart", (s) => s.rows[100].started++, /Changed source/],
    ["source gap", (s) => (s.rows[100].time += 10000), /interval/],
    ["source privacy leak", (s) => (s.rows[3].worker = "private"), /fields/],
    ["denied publication", (s) => (s.receipts[33].published = false), /Unpublished/],
    ["mismatched hash", (_, e) => (e.receipts[40].sha256 = e.receipts[30].sha256), /digest/],
    ["counter divergence", (_, e) => (e.receipts[100].sample.difficulty = "1"), /differs/],
    ["five-minute divergence", (_, e) => (e.receipts[20].sample.rate = 0), /differs/],
    ["hourly divergence", (_, e) => (e.receipts[240].sample.shares = 241), /differs/],
    ["early hourly estimate", (_, e) => (e.receipts[239].sample.trend = 0), /differs/],
    ["stale edge", (_, e) => (e.receipts[2].readAt += 36000), /Stale/],
    ["short publisher clock", (s) => s.receipts.at(-1).monotonic--, /full day/],
    ["short viewer clock", (_, e) => e.receipts.at(-1).readAt--, /full day/],
]) {
    test("reject " + issue, () => {
        // Arrange
        const [source, edge] = fixture();
        change(source, edge);
        // Act
        const compare = () => compareDay(source, edge, now);
        // Assert
        assert.throws(compare, reason);
    });
}
