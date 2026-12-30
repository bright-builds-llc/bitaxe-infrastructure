import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

function isolated(t) {
    const dir = mkdtempSync(join(tmpdir(), "private-sync-cli-"));
    t.after(() => rmSync(dir, { recursive: true }));
    // The subprocess cannot resolve the operator's AWS CLI or credential profile.
    const local = (name) => fileURLToPath(new URL(name, import.meta.url));
    symlinkSync(process.execPath, join(dir, "node"));
    for (const cmd of ["bash", "jq"])
        symlinkSync(execFileSync("which", [cmd], { encoding: "utf8" }).trim(), join(dir, cmd));
    symlinkSync(local("sync/mock-aws.mjs"), join(dir, "aws"));
    function run(args, shutdown = "stop") {
        return spawnSync(process.execPath, [local("sync.mjs"), ...args], {
            cwd: dir,
            encoding: "utf8",
            env: { PATH: dir, HOME: dir, SHUTDOWN: shutdown },
            timeout: 30000,
        });
    }
    return { run, events: () => readFileSync(join(dir, "events"), "utf8") };
}

test("a private window starts, reports and stops without publishing DNS", (t) => {
    const { run, events } = isolated(t);
    for (const args of [["start", "3"], ["status"], ["monitor"], ["stop"]]) {
        const result = run(args);
        assert.equal(result.status, 0, result.stderr);
        assert.doesNotMatch(result.stdout, /private-|example.invalid/);
        assert.equal(
            JSON.parse(result.stdout)[args[0] === "stop" ? "state" : "chain"],
            args[0] === "stop" ? "stopped" : "main",
        );
    }
    assert.equal((events().match(/ssm send-command/g) ?? []).length, 4);
    assert.doesNotMatch(events(), /change-resource|terminate-instances/);
});

test("a shutdown that would terminate the host fails before boot", (t) => {
    const { run, events } = isolated(t);
    const result = run(["start", "3"], "terminate");
    assert.equal(result.status, 1);
    assert.match(events(), /describe-instance-attribute/);
    assert.doesNotMatch(events(), /start-instances|send-command/);
});
