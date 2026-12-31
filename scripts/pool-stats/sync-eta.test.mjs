import assert from "node:assert/strict";
import test from "node:test";
import { estimate } from "./sync-eta.mjs";
import { sync } from "./sync.mjs";

const now = 1780000000;
const stop = now + 86400;
const node = {
    observedAt: now,
    stopAt: stop,
    progress: 0.25,
    initialDownload: true,
    outbound: 6,
    freeMiB: 120000,
    chain: "main",
    tipTime: 1000,
    blocks: 10,
    headers: 100,
    preHeaders: 0,
    storedBytes: 1,
    receivedBytes: 10,
    sentBytes: 0,
};
const history = Array.from({ length: 12 }, (_, i) => [
    now - (12 - i) * 300,
    0.25 - (12 - i) / 128,
    stop,
]);

test("report both clocks with their actual spans", () => {
    const { windows, warnings } = estimate(node, history);
    assert.deepEqual(warnings, []);
    assert.deepEqual(
        windows.map((r) => r.spanSeconds),
        [1200, 3600],
    );
    assert.ok(windows.every((r) => r.marginSeconds === 86400 - 28800));
});

test("heights cannot inflate a projection", () => {
    assert.deepEqual(estimate({ ...node, blocks: 99 }, history), estimate(node, history));
});

test("do not project a stalled node", () => {
    const rows = history.map(([t, , s]) => [t, 0.25, s]);
    assert.equal(estimate(node, rows).windows.length, 0);
});

test("warn if a periodic read was missed", () => {
    assert.match(
        estimate(
            node,
            history.filter((_, i) => i !== 4),
        ).warnings.join(),
        /gap/,
    );
});

test("do not borrow readings from an older window", () => {
    assert.equal(estimate({ ...node, stopAt: stop + 6000 }, history).windows.length, 0);
});

test("do not estimate a complete download before the tip check", () => {
    assert.equal(estimate({ ...node, initialDownload: false }, history).windows.length, 0);
});

test("check the response without starting or stopping a host", async () => {
    const checks = [];
    const fixture = {
        checkedHost(state) {
            checks.push(state);
            return { id: "private" };
        },
        runGuest(id, action) {
            checks.push(action);
            return { current: node, history };
        },
    };
    const report = await sync(["estimate"], fixture);
    assert.equal(report.windows.length, 2);
    assert.deepEqual(checks, ["running", "estimate"]);
});
