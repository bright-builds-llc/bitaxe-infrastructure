import assert from "node:assert/strict";
import test from "node:test";
import { evaluate } from "./readiness.mjs";

const now = 1700000000;
const reference = {
    chain: "main",
    observedAt: now - 10,
    blocks: 100,
    bestblockhash: "0".repeat(64),
};
function sample() {
    return {
        ...reference,
        headers: 100,
        time: now - 500,
        pruned: true,
        initialblockdownload: false,
        peers: { active: true, inbound: 0, outbound: 8 },
        freeMiB: 65000,
        legacyIngress: false,
        localBlockNotifications: true,
    };
}

test("a consistent private node meets prerequisites only", () => {
    assert.deepEqual(evaluate(sample(), reference, now), {
        nodePrerequisitesMet: true,
        reasons: [],
    });
});

for (const [field, value, reason] of [
    ["chain", "regtest", "unexpected-chain-or-storage"],
    ["pruned", false, "unexpected-chain-or-storage"],
    ["initialblockdownload", true, "initial-download"],
    ["headers", 101, "headers-ahead-or-invalid"],
    ["time", now - 7201, "tip-age"],
    ["observedAt", now - 61, "stale-observation"],
    ["bestblockhash", "a".repeat(64), "independent-tip"],
    ["legacyIngress", true, "legacy-listeners"],
    ["localBlockNotifications", false, "block-notifications"],
    ["freeMiB", 1000, "disk-headroom"],
    ["peers", { active: true, outbound: 3, inbound: 1 }, "peer-state"],
]) {
    test("reject invalid " + field, () => {
        const result = evaluate({ ...sample(), [field]: value }, reference, now);
        assert.deepEqual(result, { nodePrerequisitesMet: false, reasons: [reason] });
    });
}
test("no reference cannot approve a node", () => {
    assert.deepEqual(evaluate(sample(), undefined, now).reasons, ["independent-tip"]);
});
test("reject a stale tip reference even at the same height", () => {
    assert.deepEqual(evaluate(sample(), { ...reference, observedAt: now - 121 }, now).reasons, [
        "independent-tip",
    ]);
});
