// Use only the throwaway key created for this distribution. Never log cookies.
import { sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

function encode(data) {
    return data.toString("base64").replaceAll("+", "-").replaceAll("/", "~").replaceAll("=", "_");
}

/** Construct a short-lived viewer policy for this distribution only. */
export function credentials(origin, keyId, pem, expires) {
    assert.match(origin, /^https:\/\/[a-z0-9]+\.cloudfront\.net$/);
    assert.match(keyId, /^[A-Z0-9]+$/);
    const policy = Buffer.from(
        JSON.stringify({
            Statement: [
                {
                    Resource: origin + "/*",
                    Condition: { DateLessThan: { "AWS:EpochTime": expires } },
                },
            ],
        }),
    );
    return {
        "CloudFront-Policy": encode(policy),
        "CloudFront-Signature": encode(sign("sha256", policy, pem)),
        "CloudFront-Key-Pair-Id": keyId,
        "CloudFront-Hash-Algorithm": "SHA256",
    };
}

export function viewer(work) {
    const outputs = JSON.parse(readFileSync(join(work, "edge.json")));
    const get = (key) => outputs.find((o) => o.OutputKey === key).OutputValue;
    const origin = "https://" + get("Domain");
    const pem = readFileSync(join(work, "viewer.pem"));
    const cookies = (seconds = 120) =>
        credentials(origin, get("Viewer"), pem, Math.floor(Date.now() / 1000) + seconds);
    async function request(path, auth = cookies()) {
        const headers = {};
        if (auth)
            headers.Cookie = Object.entries(auth)
                .map(([k, v]) => k + "=" + v)
                .join("; ");
        try {
            return await fetch(origin + path, {
                headers,
                redirect: "error",
                signal: AbortSignal.timeout(7500),
            });
        } catch {
            throw Error("Edge request failed before receiving a response");
        }
    }
    return { origin, cookies, request };
}

async function probe(client, target) {
    const { request, cookies } = client;
    const response = await request(target);
    assert.equal(response.status, 200, "Authenticated read");
    if (target.endsWith(".json")) assert.equal(response.headers.get("X-Stats-Source"), "live");
    const payload = await response.text();
    assert.ok(payload.length);
    const invalid = cookies();
    const sig = invalid["CloudFront-Signature"];
    invalid["CloudFront-Signature"] = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
    for (const auth of [null, cookies(-60), invalid]) {
        const denied = await request(target, auth);
        assert.equal(denied.status, 403, "Rejected viewer");
        await denied.text();
    }
    console.log("Verified signed, unsigned, expired and invalid requests for " + target);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [, , work, action] = process.argv;
    const client = viewer(work);
    if (action === "browser") {
        assert.equal(process.stdout.isTTY, undefined, "Pipe directly to the browser");
        process.stdout.write(
            JSON.stringify({ origin: client.origin, cookies: client.cookies(180) }),
        );
    } else if (action === "probe" || action === "site") {
        await probe(client, "/");
        if (action === "probe") await probe(client, "/stats/pool.json");
        for (const path of ["/input/build.tgz", "/proof/status.json"]) {
            assert.equal((await client.request(path)).status, 403, "Origin path denied");
        }
    } else throw Error("Expected site, probe or browser");
}
