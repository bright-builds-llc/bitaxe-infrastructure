// The host and viewer have separate state. Only the five aggregate projections
// cross the delivery boundary. Never return a raw export or a signed request.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { checkReceipt } from "../hour.mjs";
import { names, observation } from "../stream.mjs";

const profile = { network: "mainnet", mode: "ordinary-solo" };
const ranges = ["1H", "6H", "24H", "7D"];
const maxBytes = 1024 * 1024;
const realClock = () => ({ wall: Date.now(), monotonic: performance.now() });

function check(condition, label) {
    if (!condition) throw Error(label);
}

function journal(clock) {
    return clock === realClock
        ? { ...profile, receipts: [] }
        : { ...profile, fixture: true, receipts: [] };
}

function sha(data) {
    return createHash("sha256").update(data).digest("hex");
}

function windows(point) {
    for (const key of ["rate", "trend"]) {
        const n = point[key];
        check(n === null || (Number.isFinite(n) && n >= 0), "Bad rate");
    }
    check(
        (point.shares === null) === (point.trend === null) &&
            (point.shares === null || (Number.isSafeInteger(point.shares) && point.shares >= 0)),
        "Bad share count",
    );
    return { rate: point.rate, trend: point.trend, shares: point.shares };
}

function same(actual, expected) {
    check(isDeepStrictEqual(actual, expected), "Unexpected or inconsistent publication");
}

/** Fail closed on extra fields, a mixed snapshot, or a mismatched network. */
export function inspectBundle(files) {
    same(Object.keys(files).sort(), [...names].sort());
    const live = files["ordinary.json"];
    same(live, { version: 3, ...profile, samples: live.samples });
    check(
        Array.isArray(live.samples) && live.samples.length > 0 && live.samples.length <= 241,
        "Bad live series",
    );
    const end = live.samples.at(-1);
    let last = -1;
    for (const row of live.samples) {
        check(
            row.time > last &&
                (last < 0 || row.time - last <= 35000) &&
                row.started === end.started &&
                row.started > 0 &&
                row.started <= row.time &&
                (row.lastShare === 0 ||
                    (row.lastShare >= row.started && row.lastShare <= row.time)),
            "Disconnected live series",
        );
        same(row, { ...observation(row), ...windows(row) });
        last = row.time;
    }
    let maybeSegment;
    for (const range of ranges) {
        const history = files[range + ".json"];
        const points = history.points;
        same(history, { version: 2, ...profile, range, generatedAt: end.time, points });
        check(Array.isArray(points) && points.length > 0 && points.length <= 361, "Bad history");
        last = -1;
        for (const point of points) {
            maybeSegment ??= point.segment;
            const segment = maybeSegment;
            check(
                Number.isSafeInteger(segment) &&
                    segment >= end.started &&
                    Number.isSafeInteger(point.time) &&
                    point.time >= segment &&
                    point.time > last,
                "Disconnected history",
            );
            same(point, { time: point.time, segment, ...windows(point) });
            last = point.time;
        }
        same(points.at(-1), { time: end.time, segment: maybeSegment, ...windows(end) });
    }
    return end;
}

/** Capture one publication per new source observation in a serial writer. */
export function hostRecorder({ ordinary, limits, put, clock = realClock }) {
    const report = { ...journal(clock), rows: [] };
    const expectedLimits = [...limits];
    let maybeLast;
    let maybeReceipt;
    async function record(source, store) {
        check(!report.invalidated, "Start a new capture after a failed publication");
        report.invalidated = true;
        const { wall } = clock();
        ordinary.validateOrdinary(source, "mainnet", wall);
        check(wall >= source.time && wall - source.time < 35000, "Stale source");
        same([source.minimum, source.initial, source.maximum], expectedLimits);
        if (maybeLast) {
            if (isDeepStrictEqual(source, maybeLast)) {
                report.invalidated = false;
                return false;
            }
            check(ordinary.ordinaryContinues(source, maybeLast), "Source changed");
            check(Math.abs(source.time - maybeLast.time - 15000) <= 5000, "Missed source reading");
        }
        const row = observation(source);
        check(store.append(source, wall), "Unexpected duplicate in store");
        const files = { "ordinary.json": store.snapshot() };
        for (const range of ranges) files[range + ".json"] = store.history(range);
        // SQLite produces null-prototype objects. Validate the actual wire representation.
        check(
            files["ordinary.json"].samples.length === Math.min(report.rows.length + 1, 241),
            "Unexpected prior state",
        );
        const body = JSON.stringify(files);
        check(Buffer.byteLength(body) <= maxBytes, "Oversized publication");
        const end = inspectBundle(JSON.parse(body));
        same(observation(end), row);
        const hash = sha(body);
        const remembered = { ...source };
        check((await put(body)) === true, "Publication failed");
        const { wall: at, monotonic } = clock();
        const receipt = { time: row.time, readAt: at, monotonic };
        checkReceipt(maybeReceipt, receipt);
        report.rows.push(row);
        report.receipts.push({ source: row.time, at, monotonic, sha256: hash, published: true });
        maybeReceipt = receipt;
        maybeLast = remembered;
        report.invalidated = false;
        return true;
    }
    return { record, report };
}

/** Consume the actual signed GET response and measure only its first arrival. */
export function edgeRecorder({ request, clock = realClock }) {
    const report = journal(clock);
    async function record() {
        check(!report.invalidated, "Start a new capture after a failed read");
        report.invalidated = true;
        const response = await request("/stats/pool.json");
        check(
            response.status === 200 &&
                !response.redirected &&
                response.headers.get("content-type")?.split(";")[0].trim() === "application/json" &&
                response.headers.get("x-stats-source") === "live",
            "Private viewer read failed",
        );
        const chunks = [];
        let size = 0;
        for await (const chunk of response.body) {
            size += chunk.byteLength;
            check(size <= maxBytes, "Oversized response");
            chunks.push(chunk);
        }
        const body = Buffer.concat(chunks);
        const { wall: readAt, monotonic } = clock();
        const files = JSON.parse(body.toString("utf8"));
        const sample = inspectBundle(files);
        // The qualification writer starts with a clean store. Reject a late
        // viewer immediately, before it spends a day on an unmatched series.
        if (!report.receipts.length) {
            check(files["ordinary.json"].samples.length === 1, "Missed first generation");
        }
        check(
            !report.receipts.length || sample.started === report.receipts[0].sample.started,
            "Changed source",
        );
        const receipt = { time: sample.time, readAt, monotonic, sha256: sha(body), sample };
        const maybePrior = report.receipts.at(-1);
        if (maybePrior?.time === sample.time) {
            check(
                maybePrior.sha256 === receipt.sha256 &&
                    readAt >= maybePrior.readAt &&
                    monotonic >= maybePrior.monotonic &&
                    readAt - sample.time <= 35000,
                "Conflicting or stale cached response",
            );
            report.invalidated = false;
            return false;
        }
        checkReceipt(maybePrior, receipt);
        report.receipts.push(receipt);
        report.invalidated = false;
        return true;
    }
    return { record, report };
}
