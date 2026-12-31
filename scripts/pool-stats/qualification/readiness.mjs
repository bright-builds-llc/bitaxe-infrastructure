// A separate, trusted mainnet reference is required to confirm a completed tip.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkedHost } from "../parked.mjs";

function fresh(stamp, now, seconds) {
    return Number.isSafeInteger(stamp) && now >= stamp - 2 && now - stamp <= seconds;
}

/** Decide node prerequisites only. A matching tip does not qualify any pool or payout. */
export function evaluate(node, maybeReference, now = Math.floor(Date.now() / 1000)) {
    const reasons = [];
    const check = (ok, reason) => {
        if (!ok) reasons.push(reason);
    };
    const count = (n) => Number.isSafeInteger(n) && n > 0;
    check(node.chain === "main" && node.pruned === true, "unexpected-chain-or-storage");
    check(fresh(node.observedAt, now, 60), "stale-observation");
    check(node.initialblockdownload === false, "initial-download");
    check(count(node.blocks) && node.headers === node.blocks, "headers-ahead-or-invalid");
    check(fresh(node.time, now, 7200), "tip-age");
    check(
        node.peers?.active === true && node.peers.inbound === 0 && count(node.peers.outbound),
        "peer-state",
    );
    check(count(node.freeMiB) && node.freeMiB >= 16384, "disk-headroom");
    check(node.legacyIngress === false, "legacy-listeners");
    check(node.localBlockNotifications === true, "block-notifications");
    check(
        maybeReference?.chain === "main" &&
            fresh(maybeReference.observedAt, now, 120) &&
            maybeReference.blocks === node.blocks &&
            typeof node.bestblockhash === "string" &&
            /^[0-9a-f]{64}$/.test(node.bestblockhash) &&
            maybeReference.bestblockhash === node.bestblockhash,
        "independent-tip",
    );
    return { nodePrerequisitesMet: reasons.length === 0, reasons };
}

function readNode() {
    const { id } = checkedHost("running");
    const cmd = readFileSync(new URL("./core-readiness", import.meta.url), "utf8");
    const invoke = (...args) => {
        const result = spawnSync(
            "aws",
            ["ssm", ...args, "--region", "us-east-2", "--output", "json"],
            { encoding: "utf8", timeout: 30000, env: { ...process.env, AWS_PAGER: "" } },
        );
        if (result.status !== 0) throw Error("SSM");
        return result.stdout ? JSON.parse(result.stdout) : undefined;
    };
    const command = invoke(
        "send-command",
        "--document-name",
        "AWS-RunShellScript",
        "--instance-ids",
        id,
        "--parameters",
        JSON.stringify({
            commands: ["bash <<'CHECK_NODE'\n" + cmd + "\nCHECK_NODE"],
            executionTimeout: ["240"],
        }),
    ).Command.CommandId;
    const ids = ["--command-id", command, "--instance-id", id];
    invoke("wait", "command-executed", ...ids);
    const result = invoke("get-command-invocation", ...ids);
    if (result.CommandId !== command || result.InstanceId !== id || result.Status !== "Success")
        throw Error("Command failed");
    return JSON.parse(result.StandardOutputContent);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        const [, , maybeFile, ...extra] = process.argv;
        if (extra.length) throw Error("Usage");
        const maybeReference = maybeFile ? JSON.parse(readFileSync(maybeFile)) : undefined;
        const result = evaluate(readNode(), maybeReference);
        console.log(JSON.stringify(result));
        if (!result.nodePrerequisitesMet) process.exitCode = 2;
    } catch {
        console.error("Unable to verify the private node. No service changes made.");
        process.exitCode = 1;
    }
}
