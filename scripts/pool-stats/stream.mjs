// Only aggregate counters cross the rehearsal boundary. The process ID is
// synthetic, so the original pool's identifiers and configuration stay local.
import assert from "node:assert/strict";

export const names = ["ordinary.json", "1H.json", "6H.json", "24H.json", "7D.json"];
export const streams = ["retarget", "week"];
const interval = 15_000;
const period = 7 * 86400000;
const fields = ["time", "started", "lastShare", "accepted", "best", "difficulty"];

function canonicalUnsigned(value) {
    return (
        typeof value === "string" && /^(0|[1-9][0-9]{0,19})$/.test(value) && BigInt(value) < 2n ** 64n
    );
}

export function observation(row) {
    for (const key of ["time", "started", "lastShare"]) {
        if (!Number.isSafeInteger(row[key]) || row[key] < 0) throw Error("Invalid clock");
    }
    for (const key of ["accepted", "difficulty", "best"]) {
        if (!canonicalUnsigned(row[key])) throw Error("Invalid counter");
    }
    return Object.fromEntries(fields.map((key) => [key, row[key]]));
}

export function capturedRows(snapshot) {
    if (snapshot.version !== 3 || snapshot.mode !== "ordinary-solo" || snapshot.network !== "regtest")
        throw Error("Only the completed ordinary regtest capture is accepted");
    const rows = snapshot.samples.map(observation);
    if (!rows.length || rows.length > 241) throw Error("Unexpected capture size");
    let count = 0n;
    let work = 0n;
    const changes = [];
    for (const row of rows) {
        if (row.started !== rows[0].started) throw Error("Multiple processes in capture");
        const delta = BigInt(row.accepted) - count;
        const difficulty = BigInt(row.difficulty) - work;
        if (delta || difficulty) changes.push([delta, difficulty]);
        count += delta;
        work += difficulty;
    }
    assert.deepEqual(
        changes,
        [
            [1n, 2n],
            [1n, 1n],
        ],
        "Expected the P1 retarget",
    );
    return rows;
}

function input(row) {
    return {
        version: 1,
        network: "regtest",
        profile: "ordinary-solo",
        instance: "0".repeat(32),
        minimum: "1",
        initial: "2",
        maximum: "2",
        ...observation(row),
    };
}

/** Preserve the recorded intervals and validate each point at its original observation time. */
export function replay(store, event) {
    if (event.stream === "retarget") {
        if (!Array.isArray(event.rows) || event.rows.length > 241) throw Error("Invalid batch");
        for (const row of event.rows) store.append(input(row), event.live ? Date.now() : row.time);
        return;
    }
    if (event.stream !== "week" || !Number.isSafeInteger(event.end)) throw Error("Unknown stream");
    const started = event.end - period;
    let count = 0;
    let difficulty = 0;
    let lastShare = 0;
    for (let i = 0; i <= period / interval; i++) {
        const time = started + i * interval;
        if (i && (i % 4 === 0 || i % 7 === 0)) {
            count++;
            difficulty += count % 2 ? 2 : 1;
            lastShare = time;
        }
        const row = {
            time,
            started,
            lastShare,
            accepted: String(count),
            difficulty: String(difficulty),
            best: count ? "4" : "0",
        };
        store.append(input(row), time);
    }
}

/** Check counter continuity and the rolling window before creating any AWS resources. */
export function splitCapture(rows) {
    if (rows.length < 3 || rows[0].accepted !== "0" || rows[0].difficulty !== "0")
        throw Error("Expected a zero baseline");
    for (let i = 1; i < rows.length; i++) {
        const gap = rows[i].time - rows[i - 1].time;
        if (gap <= 0 || gap > 35000) throw Error("Interrupted capture");
    }
    const split = rows.findIndex((row) => row.accepted === "2");
    if (split < 2 || rows[split - 1].accepted !== "1") throw Error("Expected separate work intervals");
    const end = rows.at(-1);
    const baseline = rows.findLast((row) => row.time <= end.time - 300000);
    const rate = baseline
        ? (Number(BigInt(end.difficulty) - BigInt(baseline.difficulty)) * 2 ** 32 * 1000) /
          (end.time - baseline.time)
        : null;
    return { before: rows.slice(0, split), during: rows.slice(split), rate };
}
