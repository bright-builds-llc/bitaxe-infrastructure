// Two separate polling loops use real elapsed time and synthetic source data.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { captureDay } from "./capture.mjs";
import { hostRecorder, edgeRecorder } from "./record.mjs";
import { loopback } from "./loopback.mjs";
import { loadPin } from "./pin.mjs";

process.umask(0o077);
const root = fileURLToPath(new URL("../../../", import.meta.url));
mkdirSync(join(root, ".codex/tasks"), { recursive: true, mode: 0o700 });
const dest = mkdtempSync(join(root, ".codex/tasks/independent-"));
const { ordinary, openOrdinaryHistory } = await loadPin(dest);
const store = openOrdinaryHistory(join(dest, "private.sqlite"), "mainnet");
const server = await loopback();
const cancel = new AbortController();
const clock = () => ({ wall: Date.now(), monotonic: performance.now() });
const host = hostRecorder({ ordinary, clock, limits: ["512", "4096", "8192"], put: server.put });
const edge = edgeRecorder({ clock, request: server.request });
let sourcePolls = 0;
let viewerPolls = 0;
const started = Date.now();
function sample() {
    sourcePolls++;
    const i = Math.floor((Date.now() - started) / 15000);
    const time = started + i * 15000;
    return [
        {
            version: 1,
            profile: "ordinary-solo",
            network: "mainnet",
            started,
            time,
            instance: "b".repeat(32),
            minimum: "512",
            initial: "4096",
            maximum: "8192",
            accepted: String(i),
            difficulty: String(i * 4096),
            lastShare: i ? time - 100 : 0,
            best: i ? "8192" : "0",
        },
        store,
    ];
}
const job = (recorder, read) =>
    captureDay({ directory: dest, recorder, read, signal: cancel.signal });
const jobs = Promise.allSettled([
    job(host, sample),
    sleep(2300).then(() =>
        job(edge, () => {
            viewerPolls++;
            return [];
        }),
    ),
]);
try {
    // Cancel during an unfinished day. Neither side may certify the short run.
    await sleep(63000);
    cancel.abort();
    for (const result of await jobs) {
        assert.equal(result.status, "rejected");
        assert.equal(result.reason.name, "AbortError");
    }
    const partial = (name) => {
        assert.equal(existsSync(join(dest, name + ".json")), false);
        const [metadata, ...rows] = readFileSync(join(dest, name + ".partial"), "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line));
        assert.equal(metadata.fixture, true);
        return rows;
    };
    const source = partial("host"),
        viewer = partial("edge");
    assert.equal(source.length, 5);
    assert.equal(viewer.length, 5);
    for (const [i, write] of source.entries()) {
        assert.equal(write.receipt.sha256, viewer[i].receipt.sha256);
        assert.equal(write.row.time, viewer[i].receipt.time);
        assert.equal(write.row.accepted, viewer[i].receipt.sample.accepted);
    }
    assert.ok(sourcePolls > source.length && viewerPolls > viewer.length);
    console.log(
        JSON.stringify({
            fixture: true,
            sourcePolls,
            viewerPolls,
            unique: source.length,
            sourceSpanMs: source.at(-1).row.time - source[0].row.time,
            firstReadLagMs: viewer[0].receipt.readAt - source[0].receipt.at,
            partialOnly: true,
        }),
    );
} finally {
    cancel.abort();
    store.close();
    server.close();
}
