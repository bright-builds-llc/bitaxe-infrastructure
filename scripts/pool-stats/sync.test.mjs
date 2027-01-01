import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { sync, guestCommand } from "./sync.mjs";

function simulator() {
    const calls = [];
    const id = "fixture";
    const report = { state: "stopped", guestShutdown: "stop" };
    const sample = {
        chain: "main",
        blocks: 0,
        headers: 0,
        initialDownload: true,
        progress: 0,
        tipTime: 1,
        outbound: 0,
        freeMiB: 120000,
        observedAt: 20,
        stopAt: 1798917069,
        preHeaders: 0,
        storedBytes: 1,
        receivedBytes: 2,
        sentBytes: 3,
    };
    const platform = {
        checkBudget() {
            calls.push("budget");
        },
        checkedHost(state) {
            calls.push("check " + state);
            return { id, report };
        },
        move(action, host) {
            assert.equal(host, id);
            calls.push(action);
            return action === "start" ? "stopped" : "running";
        },
        wait(host, state) {
            assert.equal(host, id);
            calls.push("wait " + state);
        },
        runGuest(host, action, hours) {
            assert.equal(host, id);
            calls.push("guest " + action);
            if (action === "start") assert.equal(hours, "3");
            if (action === "protect") return { protected: true, stopAt: Number(hours) };
            return action === "stop" ? { stopped: true } : sample;
        },
    };
    return { platform, calls, sample };
}

test("default inspection never starts a node or sends a command", async () => {
    const { platform, calls } = simulator();
    const report = await sync([], platform);
    assert.equal(report.state, "stopped");
    assert.deepEqual(calls, ["budget", "check stopped"]);
});

for (const invalid of [[], ["0"], ["73"], ["2.5"], ["1h"], ["4", "any"], ["1; exit"]]) {
    test(
        "refuse an invalid duration before contacting AWS " + JSON.stringify(invalid),
        async () => {
            const { platform, calls } = simulator();
            await assert.rejects(sync(["start", ...invalid], platform));
            assert.deepEqual(calls, []);
        },
    );
}

test("private start checks both parked and running inventory", async () => {
    const { platform, calls } = simulator();
    const report = await sync(["start", "3"], platform);
    assert.equal(report.windowHours, 3);
    assert.deepEqual(calls, [
        "budget",
        "check stopped",
        "start",
        "wait running",
        "check running",
        "guest start",
        "guest protect",
    ]);
});

test("a concurrent start is never shut down by the failed runner", async () => {
    // Arrange
    const { platform, calls } = simulator();
    platform.move = (action) => {
        calls.push(action);
        return "pending";
    };
    // Act
    const run = sync(["start", "3"], platform);
    // Assert
    await assert.rejects(run, /Concurrent/);
    assert.deepEqual(calls, ["budget", "check stopped", "start"]);
});

test("substitution between boot and management stops only the host just started", async () => {
    const { platform, calls } = simulator();
    const original = platform.checkedHost;
    platform.checkedHost = (state) => (state === "running" ? { id: "other" } : original(state));
    await assert.rejects(sync(["start", "3"], platform), /replaced/);
    assert.deepEqual(calls.slice(-2), ["stop", "wait stopped"]);
    assert.ok(!calls.includes("guest start"));
});

test("invalid Core identity stops the newly booted instance", async () => {
    const { platform, sample, calls } = simulator();
    sample.chain = "regtest";
    await assert.rejects(sync(["start", "3"], platform), /Invalid node/);
    assert.deepEqual(calls.slice(-2), ["stop", "wait stopped"]);
});

test("status drops identifiers and never operates power", async () => {
    const { platform, calls, sample } = simulator();
    sample.privateField = "not-for-output";
    const report = await sync(["status"], platform);
    assert.equal("privateField" in report, false);
    assert.deepEqual(calls, ["check running", "guest status"]);
});

test("explicit stop confirms the service has stopped first", async () => {
    const { platform, calls } = simulator();
    await sync(["stop"], platform);
    assert.deepEqual(calls, ["check running", "guest stop", "stop", "wait stopped"]);
});

test("refuse to stop an unrecognized session", async () => {
    const { platform, calls } = simulator();
    platform.runGuest = () => ({});
    await assert.rejects(sync(["stop"], platform));
    assert.equal(calls.includes("stop"), false);
});

test("the management shell receives the checked-in config and guest script intact", () => {
    // Arrange: intercept the outer shell's bash command without running guest code.
    const command = guestCommand("start", "3");
    const script = readFileSync(new URL("./sync/guest", import.meta.url), "utf8");
    const config = readFileSync(new URL("./sync/bitcoin.conf", import.meta.url), "utf8");
    const inspect =
        'bash() { printf "%s" "$2" >&2; [ "$3 $4 $5" = "sync-core start 3" ] && cat; }\n';
    // Act
    const result = spawnSync("/bin/sh", ["-c", inspect + command], { encoding: "utf8" });
    // Assert
    assert.equal(result.status, 0);
    assert.equal(result.stderr, script);
    assert.equal(result.stdout, config);
});

test("initial Core configuration is walletless, offline and loopback-only", () => {
    const config = readFileSync(new URL("./sync/bitcoin.conf", import.meta.url), "utf8");
    const flags = config
        .trim()
        .split("\n")
        .filter((line) => !line.startsWith("#"));
    assert.deepEqual(flags, [
        "chain=main",
        "disablewallet=1",
        "networkactive=0",
        "listen=0",
        "listenonion=0",
        "prune=50000",
        "txindex=0",
        "blockfilterindex=0",
        "maxuploadtarget=1000",
        "server=1",
        "[main]",
        "rpcbind=127.0.0.1",
        "rpcallowip=127.0.0.1",
        "rpcport=8332",
    ]);
});

test("an existing window arms without a power change", async () => {
    const { platform, calls } = simulator();
    const report = await sync(["protect", "1798917069"], platform);
    assert.deepEqual(calls, ["check running", "guest protect"]);
    assert.deepEqual(report, { protected: true, stopAt: 1798917069 });
});
test("a changed deadline cannot be treated as protected", async () => {
    const { platform, calls } = simulator();
    platform.runGuest = () => ({ protected: true, stopAt: 1798956179 });
    await assert.rejects(sync(["protect", "1798917069"], platform), /timer mismatch/);
    assert.deepEqual(calls, ["check running"]);
});
test("invalid stop input does not reach the management shell", () => {
    assert.throws(() => guestCommand("protect", "1798917069; exit"), /stop epoch/);
});
