// Temporary in-place EC2 resize for an already active, time-bounded Core window.
// Never provision a replacement instance, alter the disk or publish DNS.
import { mkdirSync, readFileSync, writeFileSync, lstatSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { aws } from "./parked.mjs";
import { cloud, progressReport, protect } from "./sync.mjs";

const small = "m7i.large";
const large = "r7i.xlarge";
const now = () => Math.floor(Date.now() / 1000);
function requireStep(ok, step) {
    if (!ok) throw Error(step);
}

const platform = {
    ...cloud,
    now,
    resize(id, type) {
        aws(
            "ec2",
            "modify-instance-attribute",
            "--instance-id",
            id,
            "--instance-type",
            "Value=" + type,
        );
    },
    note(message) {
        console.log(new Date().toISOString(), message);
    },
};

function verify(p, window, state, type) {
    const host = p.checkedHost(state, type);
    requireStep(
        host.id === window.id && host.diskId === window.diskId && host.report.instanceType === type,
        "Unexpected host or disk",
    );
}

async function boot(p, window, type) {
    const { id, stopAt, blocks } = window;
    verify(p, window, "stopped", type);
    requireStep(stopAt - p.now() > 600, "Insufficient window");
    requireStep(p.move("start", id) === "stopped", "Concurrent boot");
    try {
        await p.wait(id, "running");
        verify(p, window, "running", type);
        p.note("Running host and retained encrypted disk verified.");
        const profile = type === large ? "accelerated" : "baseline";
        const fresh = await p.runGuest(id, profile, String(stopAt));
        requireStep(
            fresh.stopAt === stopAt && fresh.chain === "main" && fresh.blocks >= blocks,
            "Node continuity failure",
        );
        await protect(p, id, stopAt);
        const sample = progressReport(await p.runGuest(id, "monitor"));
        requireStep(
            sample.stopAt === stopAt &&
                sample.blocks >= blocks &&
                sample.performance?.cacheMiB === (type === large ? 8192 : 1024),
            "Monitor continuity failure",
        );
        return { instanceType: type, ...sample };
    } catch (error) {
        // A boot without a verified deadline must never leave a paid host running.
        p.move("stop", id);
        await p.wait(id, "stopped");
        throw error;
    }
}

/** Bind the return to the exact machine, EBS disk and original approved stop. */
export async function resizeWindow(action, stopAt, journal, p = platform) {
    requireStep(Number.isSafeInteger(stopAt) && stopAt > 0, "Invalid deadline");
    if (action === "restore-parked") {
        const window = journal.load();
        requireStep(window.stopAt === stopAt && p.now() >= stopAt, "Not the expired window");
        verify(p, window, "stopped", large);
        p.resize(window.id, small);
        verify(p, window, "stopped", small);
        return { state: "stopped", instanceType: small };
    }
    requireStep(action === "accelerate", "Invalid action");
    requireStep(
        stopAt - p.now() > 900 && stopAt - p.now() <= 72 * 3600,
        "Outside authorized interval",
    );
    p.checkBudget();
    const selected = p.checkedHost("running", small);
    const { id, diskId } = selected;
    requireStep(id && diskId && selected.report.instanceType === small, "Source mismatch");
    const sample = progressReport(await p.runGuest(id, "status"));
    requireStep(
        sample.stopAt === stopAt && Math.abs(p.now() - sample.observedAt) < 60,
        "Unexpected window",
    );
    requireStep(sample.outbound > 0 && sample.blocks > 0, "No active chain");
    const window = { id, diskId, stopAt, blocks: sample.blocks };
    requireStep(sample.initialDownload === true, "No initial download");
    journal.save({ ...window, baseline: sample });
    p.note("Verified source, progress and deadline. Stopping Core cleanly.");
    const result = await p.runGuest(id, "stop");
    requireStep(result.stopped === true, "Service still active");
    requireStep(p.move("stop", id) === "running", "Unexpected power state");
    await p.wait(id, "stopped");
    verify(p, window, "stopped", small);
    p.note("Stopped. Changing only the instance type.");
    try {
        p.resize(id, large);
        return await boot(p, window, large);
    } catch (error) {
        // Only roll back if EC2 confirms the original instance is still stopped.
        p.note("Checking the stopped machine before attempting baseline recovery.");
        if (largeOrSmall(p, window) === large) p.resize(id, small);
        if (stopAt - p.now() > 900) await boot(p, window, small);
        throw error;
    }
}

function largeOrSmall(p, window) {
    try {
        verify(p, window, "stopped", large);
        return large;
    } catch {
        verify(p, window, "stopped", small);
        return small;
    }
}

function privateJournal(stopAt) {
    const dir = fileURLToPath(new URL("../../.codex/tasks/", import.meta.url));
    const path = join(dir, "private-resize-" + stopAt + ".json");
    return {
        save(data) {
            mkdirSync(dir, { recursive: true, mode: 0o700 });
            writeFileSync(path, JSON.stringify(data), { flag: "wx", mode: 0o600 });
        },
        load() {
            const stat = lstatSync(path);
            requireStep(
                stat.isFile() && !(stat.mode & 0o077) && stat.uid === process.getuid(),
                "Unsafe journal",
            );
            return JSON.parse(readFileSync(path, "utf8"));
        },
    };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        const [action, expiry, ...extra] = process.argv.slice(2);
        requireStep(
            !extra.length && /^[1-9][0-9]{9}$/.test(expiry),
            "Expected operation and approved stop epoch",
        );
        const stopAt = Number(expiry);
        console.log(JSON.stringify(await resizeWindow(action, stopAt, privateJournal(stopAt))));
    } catch {
        console.error(
            "Window resize failed. Verify the host, volume, deadline and node before another action.",
        );
        process.exitCode = 1;
    }
}
