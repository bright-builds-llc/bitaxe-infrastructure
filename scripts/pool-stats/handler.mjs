import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openOrdinaryHistory } from "./history.mjs";
import { publish } from "./publish.mjs";
import { names, replay, streams } from "./stream.mjs";

const s3 = new S3Client({});
const Bucket = process.env.STORE;
function get(Key) {
    return s3.send(new GetObjectCommand({ Bucket, Key }));
}
function put(Key, Body, options) {
    return s3.send(new PutObjectCommand({ Bucket, Key, Body, ...options }));
}

function rebuild(path, event) {
    const store = openOrdinaryHistory(join(path, "checkpoint.sqlite"), "regtest");
    try {
        replay(store, event);
        const directory = join(path, "snapshots");
        mkdirSync(directory, { mode: 0o700 });
        publish(store, directory);
        return Object.fromEntries(
            names.map((name) => [name, JSON.parse(readFileSync(join(directory, name), "utf8"))]),
        );
    } finally {
        // Closing the only connection folds WAL frames into the SQLite checkpoint.
        store.close();
    }
}

/** IAM-only, serial invocation. Never let an old checkpoint overwrite a newer one. */
export async function collect(event) {
    const { stream, initial } = event;
    if (!streams.includes(stream) || typeof initial !== "boolean") throw Error("Unknown rehearsal");
    const root = mkdtempSync(join(tmpdir(), "ordinary-"));
    const path = join(root, "checkpoint.sqlite");
    const key = `state/${stream}.sqlite`;
    try {
        let precondition = { IfNoneMatch: "*" };
        if (!initial) {
            const prior = await get(key);
            writeFileSync(path, await prior.Body.transformToByteArray(), { mode: 0o600 });
            precondition = { IfMatch: prior.ETag };
        }
        const files = rebuild(root, event);
        const end = files["ordinary.json"].samples.at(-1);
        if (!end) throw Error("No observations");
        await put(key, readFileSync(path), precondition);
        const summary = { stream, time: end.time, accepted: end.accepted, difficulty: end.difficulty };
        // All five exports change in a single S3 write. A denied publication cannot
        // leave live and historical readers on different generations.
        try {
            await put(`published/${stream}.json`, JSON.stringify(files), {
                ContentType: "application/json",
                CacheControl: "no-store",
            });
        } catch (error) {
            if (error.name !== "AccessDenied") throw error;
            return { ...summary, publication: "denied" };
        }
        return { ...summary, publication: "ok" };
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}

/** The reader role has no write permission and cannot read checkpoints. */
export async function read({ stream, probe }) {
    if (!streams.includes(stream)) throw Error("Unknown rehearsal");
    if (probe) {
        try {
            if (probe === "state") await get(`state/${stream}.sqlite`);
            else if (probe === "write")
                await put("published/negative-control", "unexpected", { IfNoneMatch: "*" });
            else throw Error("Unknown probe");
        } catch (error) {
            if (error.name === "AccessDenied") return { denied: true };
            throw error;
        }
        throw Error("Unexpected reader permissions");
    }
    const obj = await get(`published/${stream}.json`);
    return JSON.parse(await obj.Body.transformToString());
}
