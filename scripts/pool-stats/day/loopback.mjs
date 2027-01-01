// Exercise a signed-cookie exchange with a test key that never leaves this process.
import { generateKeyPairSync, verify } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { credentials } from "../hosted/viewer.mjs";

const resource = "https://dfixture.cloudfront.net";
const path = "/stats/pool.json";
const decode = (raw) =>
    Buffer.from(raw.replaceAll("-", "+").replaceAll("~", "/").replaceAll("_", "="), "base64");

function valid(header, publicKey, now) {
    if (!header) return false;
    const jar = Object.fromEntries(header.split("; ").map((part) => part.split("=")));
    if (
        jar["CloudFront-Key-Pair-Id"] !== "FIXTURE" ||
        jar["CloudFront-Hash-Algorithm"] !== "SHA256"
    )
        return false;
    const payload = decode(jar["CloudFront-Policy"]);
    if (!verify("sha256", payload, publicKey, decode(jar["CloudFront-Signature"]))) return false;
    const {
        Statement: [policy],
    } = JSON.parse(payload);
    return (
        policy.Resource === resource + "/*" && policy.Condition.DateLessThan["AWS:EpochTime"] > now
    );
}

/** An isolated local approximation. Never resolve the example distribution. */
export async function loopback() {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    let current;
    const unix = () => Math.floor(Date.now() / 1000);
    const server = createServer((req, res) => {
        try {
            if (
                req.method !== "GET" ||
                req.url !== path ||
                !valid(req.headers.cookie, publicKey, unix())
            ) {
                res.writeHead(403).end();
                return;
            }
            if (!current) {
                res.writeHead(404).end();
                return;
            }
            res.writeHead(200, {
                "Content-Type": "application/json",
                "X-Stats-Source": "live",
                "Cache-Control": "private, no-store",
            });
            res.end(current);
        } catch {
            res.writeHead(403).end();
        }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = "http://127.0.0.1:" + server.address().port;
    function request(target, mode = "signed") {
        if (target !== path) throw Error("Unexpected target");
        const jar = credentials(
            resource,
            "FIXTURE",
            privateKey,
            unix() + (mode === "expired" ? -60 : 120),
        );
        if (mode === "invalid") jar["CloudFront-Signature"] = "invalid";
        const headers =
            mode === "unsigned"
                ? {}
                : {
                      cookie: Object.entries(jar)
                          .map(([k, v]) => k + "=" + v)
                          .join("; "),
                  };
        return fetch(origin + path, {
            headers,
            redirect: "error",
            signal: AbortSignal.timeout(5000),
        });
    }
    return {
        request,
        put: (body) => {
            current = body;
            return true;
        },
        close: () => server.close(),
    };
}
