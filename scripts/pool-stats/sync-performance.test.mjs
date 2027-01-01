import assert from "node:assert/strict";
import { test } from "node:test";
import { measureInterval } from "./sync-performance.mjs";
import { progressReport } from "./sync.mjs";

const base = {
    observedAt: 100,
    blocks: 1,
    progress: 0.5,
    stopAt: 8000,
    receivedBytes: 0,
    sentBytes: 0,
    performance: {
        cpuTicks: 100,
        busyTicks: 0,
        waitTicks: 0,
        readBytes: 0,
        writeBytes: 0,
        cacheMiB: 8192,
    },
};
const end = {
    ...base,
    observedAt: 3700,
    blocks: 11,
    progress: 0.625,
    receivedBytes: 3600 * 1048576,
    performance: {
        ...base.performance,
        cpuTicks: 300,
        busyTicks: 100,
        waitTicks: 30,
        readBytes: 7200 * 1048576,
    },
};

test("use measured wall and CPU intervals including all processors", () => {
    assert.deepEqual(measureInterval(base, end), {
        seconds: 3600,
        cpuBusyPct: 50,
        ioWaitPct: 15,
        coreReadMiBps: 2,
        coreWriteMiBps: 0,
        receivedMiBps: 1,
        sentMiBps: 0,
        blocksPerHour: 10,
        progressPointsPerHour: 12.5,
    });
});
test("skip reset Core counters", () => {
    assert.equal(
        measureInterval({ ...base, receivedBytes: end.receivedBytes + 20 }, end),
        undefined,
    );
});
test("separate host boots and cache profiles", () => {
    assert.equal(
        measureInterval(base, { ...end, performance: { ...end.performance, cacheMiB: 1024 } }),
        undefined,
    );
});
test("redact other process details from the operator report", () => {
    const current = {
        ...end,
        chain: "main",
        headers: 12,
        initialDownload: true,
        outbound: 1,
        tipTime: 2,
        freeMiB: 100000,
        preHeaders: 0,
        storedBytes: 0,
        performance: {
            ...end.performance,
            availableMiB: 12200,
            coreRssMiB: 4096,
            privateField: "hidden",
        },
    };
    const result = progressReport(current);
    assert.equal(result.performance.cacheMiB, 8192);
    assert.equal("privateField" in result.performance, false);
});
