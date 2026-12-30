// The miner runs in the operator's isolated local harness, never in Lambda.
// Only six aggregate counters from a strict source enter the AWS data path.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, openSync, readFileSync, closeSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { observation } from "./stream.mjs";

/** Run one isolated, pinned regtest with a local-only source identity. */
export async function withPool({ root, binary }, args, observe) {
    const harness = join(root, "hydrapool");
    const directory = join(harness, "target/ordinary-regtest");
    const { readOrdinary, validateOrdinary } = await import(
        pathToFileURL(join(root, "bundle/ordinary.mjs"))
    );
    const log = join(root, "mining.log");
    const fd = openSync(log, "wx", 0o600);
    const child = spawn("bash", args, {
        cwd: harness,
        detached: true,
        stdio: ["ignore", fd, fd],
        env: {
            HOME: process.env.HOME,
            PATH: process.env.PATH,
            TMPDIR: process.env.TMPDIR,
            HYDRAPOOL_BINARY: binary,
            GATE_ROOT: join(root, "gate"),
        },
    });
    closeSync(fd);
    let stopped = false;
    const cancel = () => {
        stopped = true;
        if (child.pid && child.exitCode === null && !child.signalCode)
            process.kill(-child.pid, "SIGTERM");
    };
    const exited = new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", resolve);
    });
    process.once("SIGTERM", cancel);
    process.once("SIGINT", cancel);
    let instance;
    async function read() {
        if (!existsSync(join(directory, "ordinary-v1.json"))) return;
        const source = await readOrdinary(directory);
        validateOrdinary(source, "regtest", Date.now());
        instance ??= source.instance;
        if (
            source.instance !== instance ||
            source.initial !== "2" ||
            source.minimum !== "1" ||
            source.maximum !== "2"
        )
            throw Error("Unexpected source or process change");
        return observation(source);
    }
    function proof() {
        assert.equal(child.exitCode, 0, "Isolated harness did not complete");
        const proof = JSON.parse(readFileSync(log, "utf8").trim().split("\n").at(-1));
        assert.equal(proof.network, "regtest");
        assert.equal(proof.sessions, 1);
        assert.deepEqual(proof.assignments, [2, 1]);
        assert.deepEqual(proof.heights, [133, 134]);
        assert.deepEqual(proof.work, [0, 2, 3]);
        return proof;
    }
    try {
        return await observe({ read, proof, directory, child, exited, stopped: () => stopped });
    } finally {
        process.off("SIGTERM", cancel);
        process.off("SIGINT", cancel);
        cancel();
        await exited;
    }
}

export async function runLive(options) {
    return withPool(options, ["scripts/p1/regtest.sh", "retarget"], (pool) =>
        checkOutage(options, pool),
    );
}

async function checkOutage({ invoke, save }, { read, proof, child, stopped }) {
    const rows = [];
    let prior;
    let firstDenied;
    let denied = 0;
    let lastPublished;
    const deadline = Date.now() + 32 * 60_000;
    while (!stopped() && Date.now() < deadline) {
        if (child.signalCode || (child.exitCode !== null && child.exitCode !== 0))
            throw Error("Local closed rehearsal failed. Review the private mining log.");
        const row = await read();
        if (row) {
            const previous = rows.at(-1);
            if (!previous || row.time > previous.time) {
                if (previous && row.time - previous.time > 35000)
                    throw Error("Missing live samples");
                const result = invoke("Collect", `live-${rows.length}`, {
                    stream: "retarget",
                    initial: !rows.length,
                    live: true,
                    rows: [row],
                });
                assert.equal(result.time, row.time);
                assert.equal(result.accepted, row.accepted);
                assert.equal(result.difficulty, row.difficulty);
                if (!rows.length) {
                    assert.equal(result.publication, "ok");
                    assert.equal(row.accepted, "0");
                    for (const probe of ["state", "write"]) {
                        assert.deepEqual(invoke("Read", probe, { stream: "retarget", probe }), {
                            denied: true,
                        });
                    }
                    save("ready.json", { ok: true });
                    console.log("Fresh regtest feed reached AWS. Reader controls passed.");
                }
                if (result.publication === "denied") {
                    if (!prior) {
                        prior = invoke("Read", "prior", { stream: "retarget" });
                        assert.equal(prior["ordinary.json"].samples.at(-1).time, lastPublished);
                        firstDenied = row.time;
                        console.log("Publication denied before the first qualifying share.");
                    }
                    denied++;
                } else {
                    assert.equal(result.publication, "ok");
                    assert.equal(row.accepted, "0");
                    assert.equal(denied, 0);
                    lastPublished = row.time;
                }
                if (previous && previous.accepted !== row.accepted) {
                    assert.ok(firstDenied < row.lastShare);
                    console.log(
                        `AWS checkpoint advanced under denial: accepted ${row.accepted}, work ${row.difficulty}.`,
                    );
                }
                rows.push(row);
            }
        }
        if (child.exitCode === 0) break;
        await sleep(1500);
    }
    assert.ok(denied >= 2 && rows.at(-1).accepted === "2");
    assert.deepEqual(invoke("Read", "during", { stream: "retarget" }), prior);
    save("rows.json", rows);
    save("live-summary.json", {
        observations: rows.length,
        denied,
        firstDenied,
        lastPublished,
        proof: proof(),
    });
    console.log(
        "Both blocks confirmed with publishing disabled. Reader still serves the last good generation.",
    );
}
