import assert from "node:assert/strict";
import test from "node:test";
import {
    chmodSync,
    existsSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureDay, journaled } from "./capture.mjs";

function workspace(t) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "private-journal-")));
    t.after(() => rmSync(dir, { recursive: true }));
    return dir;
}
function reader() {
    const report = {
        network: "mainnet",
        mode: "ordinary-solo",
        fixture: true,
        invalidated: false,
        receipts: [],
    };
    return {
        report,
        async record(time) {
            if (time === report.receipts.at(-1)?.time) return false;
            if (!time) throw Error("source unavailable");
            report.receipts.push({ time, readAt: time + 1, monotonic: time + 1 });
            return true;
        },
    };
}

test("keep independently inspectable owner-only evidence without writing duplicate cache hits", async (t) => {
    // Arrange
    const dir = workspace(t);
    const output = join(dir, "edge.partial");
    const journal = journaled(dir, reader());
    // Act
    await journal.record(2000);
    await journal.record(2000);
    journal.close();
    // Assert
    const lines = readFileSync(output, "utf8")
        .trim()
        .split("\n")
        .map((v) => JSON.parse(v));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].fixture, true);
    assert.equal(lines[1].receipt.time, 2000);
    assert.equal(statSync(output).mode & 0o077, 0);
    assert.equal(existsSync(join(dir, "edge.json")), false);
});

test("a failed request cannot be resumed into the same capture", async (t) => {
    const dir = workspace(t);
    const journal = journaled(dir, reader());
    await journal.record(1000);
    await assert.rejects(journal.record(0), /unavailable/);
    await assert.rejects(journal.record(16000), /closed/);
    assert.throws(() => journaled(dir, reader()), /EEXIST/);
    assert.equal(existsSync(join(dir, "edge.json")), false);
});

test("a short capture cannot produce a sealed journal", async (t) => {
    const dir = workspace(t);
    const journal = journaled(dir, reader());
    await journal.record(2000);
    assert.throws(() => journal.seal(), /Incomplete/);
    assert.equal(existsSync(join(dir, "edge.json")), false);
});

test("do not touch a prior output", (t) => {
    const dir = workspace(t);
    const path = join(dir, "edge.json");
    writeFileSync(path, "prior");
    assert.throws(() => journaled(dir, reader()), /already exists/);
    assert.equal(readFileSync(path, "utf8"), "prior");
});

test("reject a shared directory before writing", (t) => {
    const dir = workspace(t);
    chmodSync(dir, 0o755);
    assert.throws(() => journaled(dir, reader()), /private directory/);
});

test("cancelled collection cannot publish another point", async (t) => {
    const directory = workspace(t);
    const controller = new AbortController();
    const recorder = reader();
    const read = async () => {
        controller.abort();
        return [1000];
    };
    await assert.rejects(captureDay({ directory, recorder, read, signal: controller.signal }), {
        name: "AbortError",
    });
    assert.equal(recorder.report.receipts.length, 0);
});
