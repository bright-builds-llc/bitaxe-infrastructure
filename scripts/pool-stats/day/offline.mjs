// No AWS access, mining, real credentials or public endpoints. All times simulated.
import assert from "node:assert/strict";
import { loadPin } from "./pin.mjs";
import { mkdirSync, writeFileSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compareDay, compareFixtureDay } from "../compare-day.mjs";
import { hostRecorder, edgeRecorder } from "./record.mjs";
import { journaled } from "./capture.mjs";
import { loopback } from "./loopback.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
process.umask(0o077);
const outputRoot = join(root, ".codex/tasks");
if (process.argv.length > 3) throw Error("Expected one new private output directory");
if (process.argv.length === 2) mkdirSync(outputRoot, { recursive: true, mode: 0o700 });
const dest = resolve(process.argv[2] ?? join(outputRoot, "day-" + Date.now()));
mkdirSync(dest, { mode: 0o700 });
const save = (file, body) => writeFileSync(join(dest, file), body, { mode: 0o600, flag: "wx" });
const { ordinary, openOrdinaryHistory } = await loadPin(dest);
const total = 5763;
const started = Date.now() - (total - 1) * 15000 - 60000;
const limits = ["512", "4096", "8192"];
let accepted = 0n;
let work = 0n;
let lastShare = 0;
let time = started;
let latency = 0;
let body;
const clock = () => ({ wall: time + latency, monotonic: time - started + latency });
const server = await loopback();
const host = journaled(
    dest,
    hostRecorder({
        ordinary,
        limits,
        clock,
        put: async (data) => {
            body = data;
            latency = 250;
            return server.put(data);
        },
    }),
);
const edge = journaled(dest, edgeRecorder({ request: server.request, clock }));
const open = () => openOrdinaryHistory(join(dest, "history.sqlite"), "mainnet");
let store = open();
try {
    for (let i = 0; i < total; i++) {
        if (i === 2880) {
            store.close();
            store = open();
        }
        latency = 0;
        time = started + i * 15000 + (i % 3);
        if (i && (i % 4 === 0 || i % 7 === 0)) {
            accepted++;
            work += BigInt(limits[i % 3]);
            lastShare = time - 1000;
        }
        const source = {
            version: 1,
            network: "mainnet",
            profile: "ordinary-solo",
            instance: "a".repeat(32),
            started,
            time,
            minimum: limits[0],
            initial: limits[1],
            maximum: limits[2],
            accepted: String(accepted),
            difficulty: String(work),
            best: accepted ? "16384" : "0",
            lastShare,
        };
        // Exercise the same owner-only, atomically replaced exporter file as a live reader.
        save("new.fixture", JSON.stringify(source));
        renameSync(join(dest, "new.fixture"), join(dest, "ordinary-v1.json"));
        const observed = await ordinary.readOrdinary(dest);
        unlinkSync(join(dest, "ordinary-v1.json"));
        assert.equal(await host.record(observed, store), true);
        if (i === 0) {
            for (const mode of ["unsigned", "expired", "invalid"]) {
                const denied = await server.request("/stats/pool.json", mode);
                assert.equal(denied.status, 403);
                await denied.text();
            }
        }
        latency = 1000;
        assert.equal(await edge.record(), true);
        if (i % 1000 === 0) {
            latency = 1500;
            assert.equal(await edge.record(), false);
            console.log("Verified fixture readings", i + 1);
        }
    }
    assert.equal(host.seal(), total);
    assert.equal(edge.seal(), total);
    const [left, right] = ["host.json", "edge.json"].map((f) =>
        JSON.parse(readFileSync(join(dest, f), "utf8")),
    );
    assert.throws(() => compareDay(left, right), /Fixture/);
    const summary = compareFixtureDay(left, right, clock().wall);
    assert.equal(summary.observations, total);
    assert.equal(summary.assignedWorkDelta, String(work));
    assert.equal(summary.acceptedDelta, String(accepted));
    save("bundle.json", JSON.stringify({ fixture: true, bundle: JSON.parse(body) }));
    save("summary.json", JSON.stringify(summary));
    console.log("Offline synthetic comparison only", summary);
} finally {
    host.close();
    edge.close();
    store.close();
    server.close();
}
