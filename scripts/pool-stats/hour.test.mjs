import assert from "node:assert/strict";
import test from "node:test";
import { checkReceipt, complete, verifyDelivery } from "./hour.mjs";
import { names } from "./stream.mjs";

function receipt(i) {
    return { time: 15_000 * i, readAt: 15_000 * i + 2000, monotonic: 15_000 * i + 500 };
}

test("one full hour requires 241 observations at the normal cadence", () => {
    const receipts = Array.from({ length: 241 }, (_, i) => receipt(i));
    assert.equal(complete(receipts.slice(1)), false);
    assert.equal(complete(receipts), true);
});

for (const clock of ["time", "readAt", "monotonic"]) {
    test(`wait for another real observation if ${clock} falls short`, () => {
        const receipts = Array.from({ length: 241 }, (_, i) => receipt(i));
        receipts.at(-1)[clock] -= 1;
        assert.equal(complete(receipts), false);
        assert.equal(complete([...receipts, receipt(241)]), true);
    });
}

test("allow source jitter", () => {
    checkReceipt(receipt(1), { ...receipt(2), time: 30_002 });
});

test("reject a duplicate", () => {
    assert.throws(() => checkReceipt(receipt(1), receipt(1)), /source interval/);
});

test("reject one missing reading even inside the source freshness limit", () => {
    assert.throws(() => checkReceipt(receipt(1), receipt(3)), /source interval/);
});

test("reject a stale read", () => {
    assert.throws(() => checkReceipt(undefined, { ...receipt(0), readAt: 35_001 }), /Stale/);
});

test("reject a pause in readback even with fresh source timestamps", () => {
    assert.throws(() => checkReceipt(receipt(1), { ...receipt(2), monotonic: 51_000 }), /Interrupted/);
});

const row = { time: 1, accepted: "2", difficulty: "3" };
const ok = { stream: "retarget", ...row, publication: "ok" };
const files = Object.fromEntries(names.map((name) => [name, { name, rate: 0 }]));
const local = names.map((name) => JSON.stringify(files[name]));

test("accept a matching idle generation", () => {
    verifyDelivery(row, ok, files, local);
});

test("reject denied publication even when the counters are unchanged", () => {
    assert.throws(() => verifyDelivery(row, { ...ok, publication: "denied" }, files, local));
});

test("reject a stale historical file even when live data agrees", () => {
    const mixed = { ...files, "6H.json": { rate: 1 } };
    assert.throws(() => verifyDelivery(row, ok, mixed, local), /6H.json/);
});
