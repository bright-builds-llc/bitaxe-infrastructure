import test from "node:test";
import assert from "node:assert/strict";
import { resizeWindow } from "./sync-resize.mjs";
import { guestCommand } from "./sync.mjs";

const deadline = 1798917069;
const small = "m7i.large",
    large = "r7i.xlarge";
function fixture() {
    let journal;
    const log = [];
    const state = { active: true, instanceType: small, diskId: "disk", id: "host" };
    const sample = {
        chain: "main",
        blocks: 100,
        headers: 200,
        initialDownload: true,
        progress: 0.5,
        tipTime: deadline - 3000,
        outbound: 5,
        freeMiB: 100000,
        observedAt: deadline - 3000,
        stopAt: deadline,
        preHeaders: 0,
        receivedBytes: 200,
        storedBytes: 100,
        sentBytes: 20,
    };
    const history = {
        load: () => journal,
        save: (data) => {
            assert.equal(journal, undefined);
            journal = data;
        },
    };
    const p = {
        now: () => deadline - 3000,
        note: () => {},
        checkBudget() {
            log.push("budget");
        },
        checkedHost(status, type) {
            assert.equal(state.active, status === "running");
            assert.equal(state.instanceType, type);
            return { ...state, report: { instanceType: state.instanceType } };
        },
        move(action, id) {
            assert.equal(id, "host");
            log.push(action);
            const prev = state.active ? "running" : "stopped";
            state.active = action === "start";
            return prev;
        },
        wait(id, status) {
            assert.equal(id, "host");
            assert.equal(state.active, status === "running");
        },
        resize(id, type) {
            assert.equal(state.active, false);
            assert.equal(id, "host");
            state.instanceType = type;
            log.push(type);
        },
        runGuest(id, action, value) {
            assert.equal(id, "host");
            assert.ok(state.active);
            log.push(action);
            if (action === "stop") return { stopped: true };
            if (["protect", "accelerated", "baseline"].includes(action))
                assert.equal(value, String(deadline));
            if (action === "protect") return { protected: true, stopAt: deadline };
            if (action === "monitor")
                return {
                    ...sample,
                    performance: {
                        cpuTicks: 1000,
                        busyTicks: 100,
                        waitTicks: 200,
                        availableMiB: 4000,
                        coreRssMiB: 1024,
                        readBytes: 20,
                        writeBytes: 10,
                        cacheMiB: state.instanceType === large ? 8192 : 1024,
                    },
                };
            return sample;
        },
    };
    const run = (action) => resizeWindow(action, deadline, history, p);
    return { p, run, log, state, sample, history };
}

test("the live host is never downsized by a restore command", async () => {
    const { run, log, state, sample } = fixture();
    await run("accelerate");
    assert.deepEqual(log, [
        "budget",
        "status",
        "stop",
        "stop",
        large,
        "start",
        "accelerated",
        "protect",
        "monitor",
    ]);
    sample.blocks = sample.headers;
    sample.initialDownload = false;
    await assert.rejects(run("restore"), /Invalid action/);
    assert.equal(state.instanceType, large);
    assert.equal(state.diskId, "disk");
    assert.equal(log.filter((x) => x === "start").length, 1);
});

test("a different deadline cannot stop a running host", async () => {
    const { run, sample, log } = fixture();
    sample.stopAt++;
    await assert.rejects(run("accelerate"), /window/);
    assert.deepEqual(log, ["budget", "status"]);
});

test("refuse to act on a changed disk", async () => {
    const { run, p, state, log } = fixture();
    p.wait = () => {
        state.diskId = "other";
    };
    await assert.rejects(run("accelerate"), /Unexpected host or disk/);
    assert.ok(!log.includes("start"));
});

test("rollback to the baseline on accelerated startup failure", async () => {
    const { run, p, state, log } = fixture();
    const normal = p.runGuest;
    p.runGuest = (id, action, value) => {
        if (action === "accelerated") throw Error("simulated startup failure");
        return normal(id, action, value);
    };
    await assert.rejects(run("accelerate"), /simulated/);
    assert.equal(state.instanceType, small);
    assert.ok(state.active);
    assert.deepEqual(log.slice(-4), ["start", "baseline", "protect", "monitor"]);
});

test("return cannot interrupt an unfinished download", async () => {
    const { run, state } = fixture();
    await run("accelerate");
    await assert.rejects(run("restore"), /Invalid action/);
    assert.ok(state.active);
    assert.equal(state.instanceType, large);
});

test("after expiry restore the original type without starting the host", async () => {
    const { run, p, state, log } = fixture();
    await run("accelerate");
    state.active = false;
    p.now = () => deadline + 1;
    const report = await run("restore-parked");
    assert.deepEqual(report, { state: "stopped", instanceType: small });
    assert.equal(log.filter((x) => x === "start").length, 1);
});

test("reject malformed command data", () => {
    assert.throws(() => guestCommand("accelerated", "72"));
    assert.throws(() => guestCommand("baseline", "1798917069; exit"));
});

test("do not leave a larger host running with an unverified cache", async () => {
    const { run, p, state } = fixture();
    const guest = p.runGuest;
    p.runGuest = (...args) => {
        const response = guest(...args);
        if (args[1] === "monitor") response.performance.cacheMiB = 1024;
        return response;
    };
    await assert.rejects(run("accelerate"), /Monitor continuity/);
    assert.equal(state.instanceType, small);
    assert.ok(state.active);
});
test("a foreign or replaced instance cannot be reverted from the journal", async () => {
    const { run, state, p } = fixture();
    await run("accelerate");
    state.active = false;
    p.now = () => deadline + 10;
    state.diskId = "another-disk";
    await assert.rejects(run("restore-parked"), /Unexpected host or disk/);
    assert.equal(state.instanceType, large);
    assert.ok(!state.active);
});
