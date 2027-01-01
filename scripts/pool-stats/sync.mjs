// Separate operator path. Never use staging/power here because it publishes DNS.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { measureInterval } from "./sync-performance.mjs";
import { estimate } from "./sync-eta.mjs";
import { aws, checkBudget, checkedHost } from "./parked.mjs";

function check(ok, message) {
    if (!ok) throw new Error(message);
}

function approvedStop(value) {
    check(/^[1-9][0-9]{9}$/.test(value), "Expected approved UTC stop epoch");
    return Number(value);
}

function duration(value) {
    check(/^([1-9]|[1-6][0-9]|7[0-2])$/.test(value), "Expected a 1–72 hour window");
    return value;
}

/** Package only checked-in guest code and policy, never operator-provided shell text. */
export function guestCommand(action, hours) {
    check(
        [
            "start",
            "status",
            "estimate",
            "monitor",
            "park",
            "protect",
            "stop",
            "accelerated",
            "baseline",
        ].includes(action),
        "Unknown operation",
    );
    const read = (name) => readFileSync(new URL("./sync/" + name, import.meta.url), "utf8");
    const scripts = {
        status: "probe",
        estimate: "estimate",
        monitor: "monitor",
        protect: "protect",
        park: "park",
        start: "guest",
        accelerated: "guest",
        baseline: "guest",
        stop: "guest",
    };
    const guest = read(scripts[action]);
    const config =
        action === "monitor"
            ? read("probe")
            : action === "protect"
              ? read("resume")
              : action === "park"
                ? read("finish")
                : read("bitcoin.conf");
    const args =
        action === "start"
            ? "start " + duration(hours)
            : ["park", "protect", "accelerated", "baseline"].includes(action)
              ? action + " " + approvedStop(hours)
              : action;
    return (
        "bash -c '" +
        guest.replaceAll("'", "'\\''") +
        "' sync-core " +
        args +
        " <<'SYNC_CONFIG'\n" +
        config +
        "SYNC_CONFIG\n"
    );
}

function reading(value) {
    const { chain, blocks, headers, initialDownload, progress, tipTime, outbound, freeMiB } = value;
    check(
        chain === "main" &&
            typeof initialDownload === "boolean" &&
            [blocks, headers, tipTime, outbound, freeMiB].every(
                (n) => Number.isSafeInteger(n) && n >= 0,
            ) &&
            typeof progress === "number" &&
            progress >= 0 &&
            progress <= 1,
        "Invalid node report",
    );
    return { chain, blocks, headers, initialDownload, progress, tipTime, outbound, freeMiB };
}

/** Distinguish header pre-sync from a stalled block download. Never infer pool readiness. */
export function progressReport(value) {
    const summary = reading(value);
    const { observedAt, stopAt, preHeaders, storedBytes, receivedBytes, sentBytes } = value;
    check(
        [observedAt, stopAt, preHeaders, storedBytes, receivedBytes, sentBytes].every(
            (n) => Number.isSafeInteger(n) && n >= 0,
        ) && stopAt > observedAt,
        "Invalid monitor values",
    );
    const performance = {};
    if (value.performance !== undefined) {
        for (const key of [
            "cpuTicks",
            "busyTicks",
            "waitTicks",
            "availableMiB",
            "coreRssMiB",
            "readBytes",
            "writeBytes",
            "cacheMiB",
        ]) {
            const metric = value.performance[key];
            check(Number.isSafeInteger(metric) && metric >= 0, "Invalid resource measurement");
            performance[key] = metric;
        }
    }
    let phase = "validating-blocks";
    if (!summary.outbound) phase = "waiting-for-peers";
    else if (!summary.headers) phase = preHeaders ? "header-presync" : "waiting-for-headers";
    else if (!summary.blocks) phase = "syncing-headers";
    else if (!summary.initialDownload && summary.blocks === summary.headers)
        phase = Math.abs(observedAt - summary.tipTime) > 7200 ? "check-tip" : "at-reported-tip";
    return {
        ...summary,
        ...(value.performance ? { performance } : {}),
        phase,
        observedAt,
        stopAt,
        preHeaders,
        storedBytes,
        receivedBytes,
        sentBytes,
    };
}

async function until(ready, attempts = 60) {
    for (let n = 0; n < attempts; n++) {
        const result = ready();
        if (result) return result;
        await sleep(5000);
    }
    throw Error("Timed out");
}

async function runGuest(id, action, hours) {
    await until(() =>
        aws(
            "ssm",
            "describe-instance-information",
            "--filters",
            "Key=InstanceIds,Values=" + id,
        ).InstanceInformationList.some((i) => i.InstanceId === id && i.PingStatus === "Online"),
    );
    const params = { commands: [guestCommand(action, hours)], executionTimeout: ["600"] };
    const command = aws(
        "ssm",
        "send-command",
        "--document-name",
        "AWS-RunShellScript",
        "--instance-ids",
        id,
        "--parameters",
        JSON.stringify(params),
    ).Command.CommandId;
    return until(() => {
        const [invocation] = aws(
            "ssm",
            "list-command-invocations",
            "--instance-id",
            id,
            "--command-id",
            command,
            "--details",
        ).CommandInvocations;
        if (!invocation || ["Pending", "InProgress", "Delayed"].includes(invocation.Status)) return;
        check(
            invocation.Status === "Success" &&
                invocation.InstanceId === id &&
                invocation.CommandId === command,
            "SSM failed",
        );
        return JSON.parse(invocation.CommandPlugins[0].Output);
    }, 130);
}

function move(action, id) {
    const response = aws("ec2", action + "-instances", "--instance-ids", id);
    const records = action === "start" ? response.StartingInstances : response.StoppingInstances;
    check(records.length === 1 && records[0].InstanceId === id, "Unexpected power response");
    return records[0].PreviousState.Name;
}

async function wait(id, state) {
    await until(() => {
        const result = aws("ec2", "describe-instances", "--instance-ids", id);
        const host = result.Reservations[0].Instances[0];
        return host.InstanceId === id && host.State.Name === state;
    }, 120);
}

export const cloud = { checkBudget, checkedHost, move, wait, runGuest };

export async function protect(platform, id, stopAt) {
    const deadline = approvedStop(stopAt);
    const result = await platform.runGuest(id, "protect", String(deadline));
    check(result.protected === true && result.stopAt === deadline, "Recovery timer mismatch");
    return { protected: true, stopAt: deadline };
}

/** Operate only on the mainnet staging host. No mutation without an explicit action. */
export async function sync(args, platform = cloud) {
    const [action = "plan", hours] = args;
    check(
        ["plan", "start", "status", "estimate", "monitor", "park", "protect", "stop"].includes(
            action,
        ),
        "Unknown operation",
    );
    if (action === "start") {
        check(args.length === 2, "Expected duration");
        duration(hours);
    } else if (action === "protect" || action === "park") {
        check(args.length === 2, "Missing approved deadline");
        approvedStop(hours);
    } else check(args.length <= 1, "Unexpected arguments");
    if (action === "plan" || action === "start") platform.checkBudget();
    const required = action === "plan" || action === "start" ? "stopped" : "running";
    const { id, report } = platform.checkedHost(required);
    if (action === "plan") return { ...report, budgetAlertsVerified: true };
    if (action === "park") {
        check(report.instanceType === "r7i.xlarge", "Expected accelerated instance");
        const stopAt = approvedStop(hours);
        const result = await platform.runGuest(id, action, String(stopAt));
        check(result.armed === true && result.stopAt === stopAt, "Early stop timer mismatch");
        return { armed: true, stopAt };
    }
    if (action === "protect") return protect(platform, id, hours);
    if (action === "estimate") {
        const { current, history, maybeBaseline } = await platform.runGuest(id, action);
        const node = progressReport(current);
        const maybeInterval = maybeBaseline
            ? measureInterval(progressReport(maybeBaseline), node)
            : undefined;
        return { ...node, ...estimate(node, history), maybeInterval };
    }
    if (action === "status" || action === "monitor")
        return progressReport(await platform.runGuest(id, action));
    if (action === "stop") {
        const response = await platform.runGuest(id, action);
        check(response.stopped === true, "Private service not stopped");
        platform.move("stop", id);
        await platform.wait(id, "stopped");
        return { state: "stopped" };
    }

    // A concurrent boot belongs to someone else. Never stop it on our failure path.
    check(platform.move("start", id) === "stopped", "Concurrent start");
    try {
        await platform.wait(id, "running");
        check(platform.checkedHost("running", "m7i.large").id === id, "Host replaced");
        const result = await platform.runGuest(id, "start", hours);
        const current = reading(result);
        const recovery = await protect(platform, id, result.stopAt);
        return { ...current, ...recovery, windowHours: Number(hours) };
    } catch (error) {
        platform.move("stop", id);
        await platform.wait(id, "stopped");
        throw error;
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        console.log(JSON.stringify(await sync(process.argv.slice(2))));
    } catch {
        console.error("Private sync check failed. Verify the staging host state before any retry.");
        process.exitCode = 1;
    }
}
