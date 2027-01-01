// A host and an authenticated viewer can run this independently. Neither side
// receives the other's receipt stream or advances the other side's clock.
import {
    closeSync,
    fdatasyncSync,
    existsSync,
    linkSync,
    lstatSync,
    openSync,
    readFileSync,
    realpathSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { checkReceipt } from "../hour.mjs";

const day = 86_400_000;
const expected = 5763;
function insist(condition, label) {
    if (!condition) throw Error(label);
}

/** Persist every accepted reading, then seal the exact bytes of a complete run.
 * Keep interrupted attempts private and non-resumable. A rerun needs a fresh directory.
 */
export function journaled(directory, recorder) {
    const { report } = recorder;
    const host = Array.isArray(report.rows);
    const name = host ? "host" : "edge";
    const dir = lstatSync(directory);
    insist(
        dir.isDirectory() &&
            dir.uid === process.getuid() &&
            (dir.mode & 0o077) === 0 &&
            resolve(directory) === realpathSync(directory),
        "Expected a private directory",
    );
    insist(
        !report.invalidated && report.receipts.length === 0 && (!host || report.rows.length === 0),
        "Expected a new recorder",
    );
    const target = join(directory, name + ".json");
    insist(!existsSync(target) && !existsSync(target + ".new"), "An output already exists");
    const pending = join(directory, name + ".partial");
    let maybeFd = openSync(pending, "wx+", 0o600);
    let busy = false;
    let count = 0;
    const metadata = {
        network: report.network,
        mode: report.mode,
        ...(report.fixture ? { fixture: true } : {}),
    };
    function append(entry) {
        writeFileSync(maybeFd, JSON.stringify(entry) + "\n");
        fdatasyncSync(maybeFd);
    }
    function close() {
        if (maybeFd !== undefined) closeSync(maybeFd);
        maybeFd = undefined;
    }
    try {
        append({ role: name, ...metadata });
    } catch (error) {
        close();
        throw error;
    }
    async function record(...args) {
        insist(!busy && maybeFd !== undefined, "Capture closed or busy");
        busy = true;
        try {
            const accepted = await recorder.record(...args);
            if (!accepted) return false;
            const receipt = report.receipts[count];
            insist(
                !report.invalidated &&
                    report.receipts.length === count + 1 &&
                    (!host || report.rows.length === count + 1),
                "Unexpected journal advance",
            );
            append(host ? { row: report.rows[count], receipt } : { receipt });
            count++;
            return true;
        } catch (error) {
            close();
            throw error;
        } finally {
            busy = false;
        }
    }
    function seal() {
        insist(!busy && maybeFd !== undefined, "Capture closed or busy");
        close();
        insist(!report.invalidated && count === expected, "Incomplete capture");
        const entries = readFileSync(pending, "utf8")
            .trimEnd()
            .split("\n")
            .map((line) => JSON.parse(line));
        insist(
            isDeepStrictEqual(entries.shift(), { role: name, ...metadata }),
            "Journal metadata changed",
        );
        const snapshot = {
            ...metadata,
            invalidated: false,
            receipts: entries.map((entry) => entry.receipt),
        };
        if (host) snapshot.rows = entries.map((entry) => entry.row);
        insist(isDeepStrictEqual(snapshot, report), "Journal content changed");
        const points = host
            ? snapshot.receipts.map((r) => ({
                  time: r.source,
                  readAt: r.at,
                  monotonic: r.monotonic,
              }))
            : snapshot.receipts;
        points.forEach((point, i) => checkReceipt(points[i - 1], point));
        for (const key of ["time", "readAt", "monotonic"]) {
            insist(points.at(-1)[key] - points[0][key] >= day, "Capture shorter than a day");
        }
        const temp = target + ".new";
        writeFileSync(temp, JSON.stringify(snapshot), { flag: "wx", mode: 0o600, flush: true });
        // link, unlike rename, cannot overwrite a previously sealed artifact.
        linkSync(temp, target);
        unlinkSync(temp);
        return count;
    }
    return {
        record,
        seal,
        close,
        get count() {
            return count;
        },
    };
}

/** Poll serially and independently. Callers own the source transport and its timeouts. */
export async function captureDay({ directory, recorder, read, signal }) {
    const journal = journaled(directory, recorder);
    const cutoff = performance.now() + day + 5 * 60_000;
    let lastChange = performance.now();
    try {
        while (journal.count < expected) {
            signal?.throwIfAborted();
            const args = await read();
            signal?.throwIfAborted();
            const accepted = await journal.record(...args);
            const now = performance.now();
            insist(now < cutoff && now - lastChange <= 35000, "Capture stopped advancing");
            if (accepted) lastChange = now;
            if (journal.count < expected) await sleep(1000, undefined, { signal });
        }
        signal?.throwIfAborted();
        return journal.seal();
    } finally {
        journal.close();
    }
}
