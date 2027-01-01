// Offline reconciliation. This tool has no publication or activation capability.
import { isDeepStrictEqual } from "node:util";
import { readFileSync, lstatSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkReceipt } from "./hour.mjs";
import { observation } from "./stream.mjs";

const day = 86_400_000;
const hour = 3_600_000;

function requireMatch(ok, reason) {
    if (!ok) throw Error(reason);
}

function checkSeries(rows, expectedStart) {
    let maybePrevious;
    for (const row of rows) {
        requireMatch(isDeepStrictEqual(observation(row), row), "Unexpected source fields");
        requireMatch(
            row.started > 0 && row.started <= row.time && row.started === expectedStart,
            "Changed source",
        );
        requireMatch(
            row.lastShare === 0 || (row.lastShare >= row.started && row.lastShare <= row.time),
            "Invalid share time",
        );
        requireMatch(
            (row.accepted !== "0" || (row.difficulty === "0" && row.lastShare === 0)) &&
                (row.lastShare === 0) === (row.best === "0") &&
                BigInt(row.difficulty) >= BigInt(row.accepted),
            "Invalid work",
        );
        if (maybePrevious) {
            const previous = maybePrevious;
            const elapsed = row.time - previous.time;
            requireMatch(elapsed >= 10000 && elapsed <= 20000, "Missed source interval");
            const count = BigInt(row.accepted) - BigInt(previous.accepted);
            const work = BigInt(row.difficulty) - BigInt(previous.difficulty);
            requireMatch(
                count >= 0n &&
                    work >= count &&
                    row.lastShare >= previous.lastShare &&
                    BigInt(row.best) >= BigInt(previous.best),
                "Counters regressed",
            );
            if (count === 0n)
                requireMatch(
                    work === 0n &&
                        row.lastShare === previous.lastShare &&
                        row.best === previous.best,
                    "Uncredited work",
                );
            else requireMatch(row.lastShare > 0, "Missing share time");
        }
        maybePrevious = row;
    }
}

function expectedWindow(previous, row, span) {
    const base = previous.findLast((r) => r.time <= row.time - span);
    if (!base) return { rate: null, shares: null };
    const work = BigInt(row.difficulty) - BigInt(base.difficulty);
    const shares = BigInt(row.accepted) - BigInt(base.accepted);
    requireMatch(
        work <= BigInt(Number.MAX_SAFE_INTEGER) && shares <= BigInt(Number.MAX_SAFE_INTEGER),
        "Window precision loss",
    );
    return {
        rate: (Number(work) * 2 ** 32 * 1000) / (row.time - base.time),
        shares: Number(shares),
    };
}

function verifyTime(receipts, now) {
    for (const [i, receipt] of receipts.entries()) {
        requireMatch(
            Number.isSafeInteger(receipt.readAt) &&
                receipt.readAt <= now + 1000 &&
                Number.isFinite(receipt.monotonic) &&
                receipt.monotonic >= 0,
            "Invalid receipt clock",
        );
        checkReceipt(receipts[i - 1], receipt);
    }
    for (const key of ["time", "readAt", "monotonic"]) {
        requireMatch(receipts.at(-1)[key] - receipts[0][key] >= day, "Less than one full day");
    }
}

/** Compare the two independent journals. No pooling of different networks or process runs. */
export function compareDay(source, edge, now = Date.now()) {
    requireMatch(
        !Object.hasOwn(source, "fixture") && !Object.hasOwn(edge, "fixture"),
        "Fixture is not a live qualification",
    );
    return reconcile(source, edge, now);
}

/** Run the same checks on explicitly marked artificial time and data. */
export function compareFixtureDay(source, edge, now) {
    requireMatch(
        source.fixture === true && edge.fixture === true,
        "Both journals must be fixtures",
    );
    return { ...reconcile(source, edge, now), fixture: true };
}

function reconcile(source, edge, now) {
    for (const input of [source, edge]) {
        requireMatch(!input.invalidated, "Interrupted capture");
        requireMatch(
            input.network === "mainnet" && input.mode === "ordinary-solo",
            "Expected ordinary mainnet",
        );
    }
    const { rows, receipts: writes, history = [] } = source;
    const reads = edge.receipts;
    requireMatch(
        rows.length >= 5761 && rows.length === writes.length && rows.length === reads.length,
        "Missing daily readings",
    );
    requireMatch(Array.isArray(history) && history.length <= 361, "Unexpected pre-roll");
    checkSeries([...history, ...rows], rows[0].started);
    const host = writes.map(({ source: time, at: readAt, monotonic }) => ({
        time,
        readAt,
        monotonic,
    }));
    verifyTime(host, now);
    verifyTime(reads, now);
    const previous = [...history];
    const digests = new Set();
    let maxAgeMs = 0;
    for (const [i, row] of rows.entries()) {
        const write = writes[i],
            read = reads[i];
        requireMatch(
            write.published === true && write.source === row.time && read.time === row.time,
            "Unpublished or misplaced observation",
        );
        requireMatch(
            typeof write.sha256 === "string" &&
                /^[a-f0-9]{64}$/.test(write.sha256) &&
                write.sha256 === read.sha256 &&
                !digests.has(write.sha256),
            "Publication digest mismatch",
        );
        digests.add(write.sha256);
        const short = expectedWindow(previous, row, 300000);
        const long = expectedWindow(previous, row, hour);
        requireMatch(
            isDeepStrictEqual(read.sample, {
                ...row,
                rate: short.rate,
                trend: long.rate,
                shares: long.shares,
            }),
            "Delivered sample differs from source",
        );
        maxAgeMs = Math.max(maxAgeMs, read.readAt - row.time);
        previous.push(row);
    }
    return {
        network: "mainnet",
        mode: "ordinary-solo",
        observations: rows.length,
        elapsedMs: rows.at(-1).time - rows[0].time,
        acceptedDelta: String(BigInt(rows.at(-1).accepted) - BigInt(rows[0].accepted)),
        assignedWorkDelta: String(BigInt(rows.at(-1).difficulty) - BigInt(rows[0].difficulty)),
        maxAgeMs,
    };
}

function load(path) {
    const info = lstatSync(path);
    requireMatch(
        info.isFile() &&
            info.size <= 16 * 1024 * 1024 &&
            info.uid === process.getuid() &&
            (info.mode & 0o077) === 0,
        "Expected bounded private journal",
    );
    return JSON.parse(readFileSync(path, "utf8"));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        const [, , hostPath, edgePath, ...extra] = process.argv;
        requireMatch(!extra.length && hostPath && edgePath, "Expected host and viewer journals");
        console.log(JSON.stringify(compareDay(load(hostPath), load(edgePath))));
    } catch {
        console.error(
            "Daily comparison failed. Verify private file ownership, source, continuous clocks, publication and rolling counters.",
        );
        process.exitCode = 1;
    }
}
