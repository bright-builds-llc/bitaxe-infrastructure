// Measure through the signed edge. Cache hits are evidence, never count them as new samples.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { viewer } from "./viewer.mjs";
import { observation } from "../stream.mjs";
import { checkReceipt } from "../hour.mjs";

const [, , work, action] = process.argv;
const { request } = viewer(work);
const save = (name, value) =>
    writeFileSync(join(work, name), JSON.stringify(value), { mode: 0o600 });

async function fetchPublication() {
    const response = await request("/stats/pool.json");
    assert.equal(response.status, 200, "Signed pool read");
    assert.equal(response.headers.get("x-stats-source"), "live");
    const data = await response.text();
    const at = Date.now();
    const monotonic = performance.now();
    const files = JSON.parse(data);
    const live = files["ordinary.json"];
    assert.equal(live.network, "regtest");
    assert.equal(live.mode, "ordinary-solo");
    const end = live.samples.at(-1);
    for (const range of ["1H", "6H", "24H", "7D"])
        assert.equal(files[range + ".json"].generatedAt, end.time);
    return {
        files,
        end,
        hit: response.headers.get("x-cache") === "Hit from cloudfront",
        receipt: {
            time: end.time,
            readAt: at,
            monotonic,
            sample: { ...observation(end), rate: end.rate, trend: end.trend, shares: end.shares },
            sha256: createHash("sha256").update(data).digest("hex"),
        },
    };
}

async function observe() {
    const prior = JSON.parse(readFileSync(join(work, "outage.json"))).rows.at(-1);
    const receipts = [];
    const until = performance.now() + 3900000;
    let hits = 0;
    while (performance.now() < until) {
        const { files, end, hit, receipt } = await fetchPublication();
        if (hit) hits++;
        if (end.started === prior.started) {
            assert.equal(receipts.length, 0, "Old source returned");
            assert.ok(end.time === prior.time && Date.now() - prior.time < 300000, "No new pool");
        } else if (receipt.time !== receipts.at(-1)?.time) {
            checkReceipt(receipts.at(-1), receipt);
            if (!receipts.length) {
                assert.equal(files["ordinary.json"].samples.length, 1, "Missed first observation");
                assert.equal(end.accepted, "0");
            }
            receipts.push(receipt);
            save("edge-receipts.json", {
                network: "regtest",
                mode: "ordinary-solo",
                receipts,
                hits,
            });
            if (receipts.length % 20 === 1 || receipts.length >= 241)
                console.log(
                    `Edge ${receipts.length}, accepted ${end.accepted}, assigned work ${end.difficulty}, trend ${end.trend}.`,
                );
            if (receipts.length === 243) {
                save("hour-edge.json", files);
                return;
            }
        } else {
            assert.equal(receipt.sha256, receipts.at(-1).sha256);
            assert.ok(receipt.readAt - receipt.time < 35000, "Stale generation");
        }
        await sleep(1800);
    }
    throw Error("Edge observer timed out");
}

if (action === "hour") await observe();
else if (["prior", "during", "recovered"].includes(action)) {
    const { files, end, receipt } = await fetchPublication();
    save(action + ".json", { files, receipt });
    if (action === "during")
        assert.equal(
            receipt.sha256,
            JSON.parse(readFileSync(join(work, "prior.json"))).receipt.sha256,
        );
    console.log(
        `Verified ${action} edge snapshot at ${end.time}, accepted ${end.accepted}, work ${end.difficulty}.`,
    );
} else throw Error("Unknown observation mode");
