import assert from "node:assert/strict";
import test from "node:test";
import { progressReport, guestCommand } from "./sync.mjs";

const active = {
    chain: "main",
    blocks: 1000,
    headers: 1001,
    initialDownload: true,
    progress: 0.5,
    tipTime: 10000,
    outbound: 4,
    freeMiB: 100000,
    preHeaders: 0,
    observedAt: 10010,
    stopAt: 20000,
    storedBytes: 500,
    receivedBytes: 700,
    sentBytes: 100,
};

for (const [key, values] of Object.entries({
    "header-presync": { blocks: 0, headers: 0, preHeaders: 513000 },
    "waiting-for-headers": { blocks: 0, headers: 0 },
    "waiting-for-peers": { outbound: 0 },
    "syncing-headers": { blocks: 0 },
    "validating-blocks": { blocks: 1001 },
    "check-tip": { blocks: 1001, initialDownload: false, tipTime: 1000 },
    "at-reported-tip": { blocks: 1001, initialDownload: false },
})) {
    test("classify " + key, () =>
        assert.equal(progressReport({ ...active, ...values }).phase, key),
    );
}

test("withhold progress after an expired deadline", () => {
    assert.throws(() => progressReport({ ...active, stopAt: active.observedAt }));
});

test("ignore private peer data", () => {
    const report = progressReport({ ...active, addr: "private.invalid", peerId: "private" });
    assert.deepEqual(report, { ...active, phase: "validating-blocks" });
});

test("monitor cannot invoke the node control script", () => {
    const command = guestCommand("monitor");
    assert.doesNotMatch(command, /poweroff|setnetworkactive|start_sync|stop-instances/);
    assert.match(command, /--on-unit-active=5min/);
});
