import test from "node:test";
import assert from "node:assert/strict";
import { capturedRows, observation, replay, splitCapture } from "./stream.mjs";

const base = { time: 123456, started: 123456, lastShare: 0, accepted: "0", difficulty: "0", best: "0" };
const first = { ...base, time: 138456, lastShare: 136000, accepted: "1", difficulty: "2", best: "2" };
const last = { ...first, time: 153456, lastShare: 150000, accepted: "2", difficulty: "3", best: "4" };
const capture = { version: 3, mode: "ordinary-solo", network: "regtest", samples: [base, first, last] };

test("the uploader projects six aggregate fields and nothing else", () => {
    const raw = {
        ...base,
        workername: "fixture",
        btcaddress: "fixture",
        coinbase: "fixture",
        instance: "fixture",
    };
    assert.deepEqual(observation(raw), base);
});
test("a production stream fails before transfer", () => {
    assert.throws(() => capturedRows({ ...capture, network: "mainnet" }));
});
test("a mixed or interrupted run fails the retarget check", () => {
    assert.throws(() =>
        capturedRows({ ...capture, samples: [base, { ...first, started: 130000 }, last] }),
    );
});
test("a wrong work increment fails even if the final count matches", () => {
    assert.throws(() =>
        capturedRows({ ...capture, samples: [base, { ...first, difficulty: "1" }, last] }),
    );
});
test("counter strings cannot carry metadata", () => {
    assert.throws(() => observation({ ...base, best: "1 worker" }));
});
test("retarget replay preserves time, assigned work and unlabelled totals", () => {
    const replayed = [];
    replay(
        { append: (row, time) => replayed.push([row, time]) },
        { stream: "retarget", rows: capturedRows(capture) },
    );
    assert.deepEqual(
        replayed.map(([row]) => observation(row)),
        capture.samples,
    );
    assert.ok(
        replayed.every(
            ([r, t]) => r.time === t && r.network === "regtest" && r.instance === "0".repeat(32),
        ),
    );
});
test("the accelerated stream covers a complete seven days in 15-second steps", () => {
    let count = 0;
    const end = 1700000000000;
    let previous = end - 604800000 - 15000;
    replay(
        {
            append: (row, time) => {
                assert.equal(row.network, "regtest");
                assert.equal(time - previous, 15000);
                previous = time;
                count++;
            },
        },
        { stream: "week", end },
    );
    assert.equal(previous, end);
    assert.equal(count, 40321);
});
test("unknown streams fail closed", () => {
    assert.throws(() => replay({}, { stream: "unknown" }));
});

test("a trailing idle observation stays in the denied batch", () => {
    const rows = Array.from({ length: 22 }, (_, i) => ({
        ...(i < 10 ? base : i < 20 ? first : last),
        time: base.time + i * 15000,
    }));
    const { before, during, rate } = splitCapture(rows);
    assert.equal(before.length, 20);
    assert.equal(during.length, 2);
    assert.equal(rate, (3 * 2 ** 32) / 300);
});
test("a short capture cannot claim a complete window", () => {
    assert.equal(splitCapture(capturedRows(capture)).rate, null);
});
test("an outage in the original capture is not hidden by replay", () => {
    assert.throws(
        () => splitCapture([base, first, { ...last, time: base.time + 600000 }]),
        /Interrupted/,
    );
});

test("fresh inputs use collection time instead of replaying the source clock", () => {
    const observed = [];
    const start = Date.now();
    replay(
        { append: (row, checkedAt) => observed.push({ row, checkedAt }) },
        { stream: "retarget", live: true, rows: [first] },
    );
    assert.equal(observed[0].row.time, first.time);
    assert.ok(observed[0].checkedAt >= start);
});

test("the cloud payload never carries the original process identity", () => {
    const received = [];
    replay(
        { append: (row) => received.push(row) },
        { stream: "retarget", live: true, rows: [{ ...first, instance: "private", worker: "private" }] },
    );
    assert.doesNotMatch(JSON.stringify(received), /private/);
});
