import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { basename, join } from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { capturedRows, names, splitCapture } from "./stream.mjs";

const [, , phase, root, capture] = process.argv;
const load = (name) => JSON.parse(readFileSync(join(root, name), "utf8"));
const save = (name, value) => writeFileSync(join(root, name), JSON.stringify(value), { mode: 0o600 });
process.umask(0o077);

function invoke(role, label, event) {
    const target = load("outputs.json").find((row) => row.OutputKey === role).OutputValue;
    const payload = join(root, `${label}.input`);
    const output = `${label}.output`;
    save(`${label}.input`, event);
    const result = spawnSync(
        "aws",
        [
            "lambda",
            "invoke",
            "--function-name",
            target,
            "--payload",
            `fileb://${payload}`,
            "--cli-read-timeout",
            "150",
            "--output",
            "json",
            join(root, output),
        ],
        { encoding: "utf8", env: { ...process.env, AWS_MAX_ATTEMPTS: "1" } },
    );
    if (result.status !== 0) {
        save(`${label}.failure`, result.stderr);
        throw Error(`AWS invocation failed at ${label}. Inspect the private window log.`);
    }
    const info = JSON.parse(result.stdout);
    if (info.StatusCode !== 200 || info.FunctionError) {
        const type = String(load(output).errorType)
            .replace(/[^a-zA-Z.]/g, "")
            .slice(0, 50);
        throw Error(`Function failed at ${label} (${type}). Inspect the private result.`);
    }
    return load(output);
}

// Verify a policy transition from a fresh invocation environment as well as
// checking the observed PutObject result. Do not change the function's role.
function refreshCollector(transition) {
    const window = basename(root).split(".")[0];
    assert.match(window, /^degen-pool-stats-[a-f0-9]{16}$/);
    const target = load("outputs.json").find((row) => row.OutputKey === "Collect").OutputValue;
    const cli = (...args) => {
        const result = spawnSync("aws", args, { encoding: "utf8" });
        if (result.status !== 0) throw Error("Could not verify the private collector configuration");
        return result.stdout.trim();
    };
    const owned = cli(
        "cloudformation",
        "describe-stack-resource",
        "--stack-name",
        window,
        "--logical-resource-id",
        "Collector",
        "--query",
        "StackResourceDetail.PhysicalResourceId",
        "--output",
        "text",
    );
    assert.ok(target === owned && target.startsWith(`${window}-Collector-`));
    cli(
        "lambda",
        "update-function-configuration",
        "--function-name",
        target,
        "--description",
        `Private rehearsal ${transition}`,
    );
    cli("lambda", "wait", "function-updated-v2", "--function-name", target);
}

function retrieve(stream) {
    const bundle = invoke("Read", `read-${stream}`, { stream });
    assert.deepEqual(Object.keys(bundle).sort(), [...names].sort());
    const dir = join(root, stream);
    mkdirSync(dir, { mode: 0o700 });
    for (const name of names) save(join(stream, name), bundle[name]);
    return bundle;
}

if (phase === "hour") {
    const { runHour } = await import("./hour.mjs");
    await runHour({ root, invoke, save, binary: capture });
} else if (phase === "live") {
    const { runLive } = await import("./live.mjs");
    await runLive({ root, invoke, save, binary: capture });
} else if (phase === "prepare") {
    const rows = capturedRows(JSON.parse(readFileSync(capture, "utf8")));
    splitCapture(rows);
    const last = rows.at(-1);
    assert.equal(last.accepted, "2");
    assert.ok(last.time <= Date.now() && Date.now() - rows[0].time < 6 * 86400000);
    save("rows.json", rows);
    console.log("Checked the two-block capture. Only six aggregate fields per sample will be sent.");
} else if (phase === "baseline") {
    const rows = load("rows.json");
    const result = invoke("Collect", "first", {
        stream: "retarget",
        initial: true,
        rows: splitCapture(rows).before,
    });
    assert.equal(result.publication, "ok");
    assert.equal(result.accepted, "1");
    const baseline = invoke("Read", "prior", { stream: "retarget" });
    assert.equal(baseline["ordinary.json"].samples.at(-1).difficulty, "2");
    for (const probe of ["state", "write"]) {
        assert.deepEqual(invoke("Read", probe, { stream: "retarget", probe }), { denied: true });
    }
    console.log(
        "First generation verified. Reader denied access to checkpoints and publication writes.",
    );
} else if (phase === "refresh") {
    refreshCollector("suspended");
} else if (phase === "outage") {
    const { during } = splitCapture(load("rows.json"));
    const result = invoke("Collect", "blocked", { stream: "retarget", initial: false, rows: during });
    assert.equal(result.publication, "denied");
    assert.equal(result.accepted, "2");
    assert.equal(result.difficulty, "3");
    assert.deepEqual(invoke("Read", "during", { stream: "retarget" }), load("prior.output"));
    console.log(
        "Publication denied. Checkpoint advanced to two shares, the reader retained the previous generation.",
    );
} else if (phase === "restore") {
    refreshCollector("resumed");
    const result = invoke("Collect", "recover", { stream: "retarget", initial: false, rows: [] });
    assert.equal(result.publication, "ok");
    const arrived = retrieve("retarget");
    const live = arrived["ordinary.json"];
    const rows = load("rows.json");
    assert.deepEqual(capturedRows(live), rows);
    assert.equal(live.samples.at(-1).rate, splitCapture(rows).rate);
    console.log(`Restored ${rows.length} observations from SQLite without resending the missing batch.`);
    const week = invoke("Collect", "replay", { stream: "week", initial: true, end: Date.now() });
    assert.equal(week.publication, "ok");
    const historical = retrieve("week");
    for (const range of ["1H", "6H", "24H", "7D"])
        assert.equal(historical[`${range}.json`].points.length, range === "1H" ? 241 : 361);
    console.log("Seven days of separate fixture work replayed at 15-second cadence.");
} else throw Error("Unknown rehearsal phase");
