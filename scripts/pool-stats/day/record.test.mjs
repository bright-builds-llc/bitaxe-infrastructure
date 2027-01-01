import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { hostRecorder, edgeRecorder, inspectBundle } from "./record.mjs";
import { loopback } from "./loopback.mjs";
import { compareDay, compareFixtureDay } from "../compare-day.mjs";

const clock = () => ({ wall: 100000, monotonic: 100 });
const profile = { mode: "ordinary-solo", network: "mainnet" };
function bundle(time = 99000) {
    const row = { time, rate: null, trend: null, shares: null };
    const sample = {
        ...row,
        accepted: "0",
        difficulty: "0",
        best: "0",
        lastShare: 0,
        started: 80000,
    };
    const files = { "ordinary.json": { version: 3, ...profile, samples: [sample] } };
    for (const range of ["1H", "6H", "24H", "7D"]) {
        files[range + ".json"] = {
            version: 2,
            ...profile,
            generatedAt: time,
            range,
            points: [{ ...row, segment: 80000 }],
        };
    }
    return files;
}
function writer(put) {
    const limits = ["512", "4096", "8192"];
    const ordinary = { validateOrdinary: () => {}, ordinaryContinues: () => true };
    const files = bundle();
    const store = {
        append: () => true,
        snapshot: () => files["ordinary.json"],
        history: (key) => files[key + ".json"],
    };
    const source = {
        ...files["ordinary.json"].samples[0],
        minimum: limits[0],
        initial: limits[1],
        maximum: limits[2],
        instance: "sensitive",
    };
    const host = hostRecorder({ ordinary, limits, clock, put });
    return { files, source, store, host };
}
function read(input) {
    return new Response(JSON.stringify(input), {
        headers: { "X-Stats-Source": "live", "Content-Type": "application/json" },
    });
}
test("loopback requires a valid signed request even after a successful read", async (t) => {
    const server = await loopback();
    t.after(() => server.close());
    const { source, store, host } = writer(server.put);
    const edge = edgeRecorder({ request: server.request, clock });
    await host.record(source, store);
    await edge.record();
    assert.equal(host.report.receipts[0].sha256, edge.report.receipts[0].sha256);
    for (const mode of ["unsigned", "invalid", "expired"]) {
        const response = await server.request("/stats/pool.json", mode);
        assert.equal(response.status, 403);
        await response.text();
    }
});
test("a simulated clock cannot yield live qualification", () => {
    const { host } = writer(() => true);
    const edge = edgeRecorder({ clock, request: () => read(bundle()) });
    assert.throws(() => compareDay(host.report, edge.report), /Fixture/);
    assert.throws(
        () => compareFixtureDay(host.report, { ...edge.report, fixture: false }, 100000),
        /fixtures/,
    );
});
test("duplicate readings send once and omit the local instance", async () => {
    const writes = [];
    const { source, store, host } = writer((body) => {
        writes.push(body);
        return true;
    });
    assert.equal(await host.record(source, store), true);
    assert.equal(await host.record({ ...source }, store), false);
    assert.equal(writes.length, 1);
    assert.doesNotMatch(JSON.stringify([host.report, writes]), /sensitive/);
    assert.equal(
        host.report.receipts[0].sha256,
        createHash("sha256").update(writes[0]).digest("hex"),
    );
});
test("a denied write invalidates the attempt", async () => {
    const { source, store, host } = writer(() => false);
    await assert.rejects(host.record(source, store), /Publication failed/);
    await assert.rejects(host.record(source, store), /new capture/);
    assert.equal(host.report.receipts.length, 0);
    assert.equal(host.report.invalidated, true);
});
test("do not post stale source material", async () => {
    const { source, store, host } = writer(() => assert.fail("unexpected post"));
    await assert.rejects(host.record({ ...source, time: 60000 }, store), /Stale/);
});
test("do not publish unexpected limits", async () => {
    const { source, store, host } = writer(() => assert.fail("unexpected post"));
    await assert.rejects(host.record({ ...source, maximum: "16384" }, store), /Unexpected/);
});
test("do not publish an unexpected history field", async () => {
    const { files, source, store, host } = writer(() => assert.fail("unexpected post"));
    files["6H.json"].points[0].worker = "never-export";
    await assert.rejects(host.record(source, store), /Unexpected/);
});
test("a cached response is not a new measurement", async () => {
    const data = bundle();
    const edge = edgeRecorder({ clock, request: () => read(data) });
    await edge.record();
    assert.equal(await edge.record(), false);
    assert.equal(edge.report.receipts.length, 1);
    data["ordinary.json"].samples[0].best = "100";
    await assert.rejects(edge.record(), /Conflicting/);
});
test("refuse mismatched network", () => {
    const data = bundle();
    data["ordinary.json"].network = "regtest";
    assert.throws(() => inspectBundle(data), /inconsistent/);
});
test("refuse a mixed generation", () => {
    const data = bundle();
    data["7D.json"].generatedAt--;
    assert.throws(() => inspectBundle(data), /inconsistent/);
});
test("a viewer denial cannot produce a receipt", async () => {
    const edge = edgeRecorder({ clock, request: () => new Response("", { status: 403 }) });
    await assert.rejects(edge.record(), /read failed/);
    assert.equal(edge.report.receipts.length, 0);
    assert.equal(edge.report.invalidated, true);
});
test("the reader rejects oversized input before parsing", async () => {
    const edge = edgeRecorder({ clock, request: () => read("x".repeat(1024 * 1024)) });
    await assert.rejects(edge.record(), /Oversized/);
});

test("an independently started viewer must see the first generation", async () => {
    // Arrange
    const data = bundle();
    const samples = data["ordinary.json"].samples;
    samples.unshift({ ...samples[0], time: 84000 });
    const edge = edgeRecorder({ clock, request: () => read(data) });
    // Act
    const first = edge.record();
    // Assert
    await assert.rejects(first, /Missed first generation/);
    assert.equal(edge.report.invalidated, true);
});
