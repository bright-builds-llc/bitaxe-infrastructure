import { generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { credentials } from "./viewer.mjs";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const example = "https://dexample.cloudfront.net";
const decode = (raw) =>
    Buffer.from(raw.replaceAll("-", "+").replaceAll("~", "/").replaceAll("_", "="), "base64");

test("the signature covers the exact encoded policy bytes", () => {
    const jar = credentials(example, "EXAMPLE", privateKey, 100);
    const signature = decode(jar["CloudFront-Signature"]);
    const policy = decode(jar["CloudFront-Policy"]);
    assert.equal(verify("sha256", policy, publicKey, signature), true);
});

test("the policy covers just the intended host until expiry", () => {
    const jar = credentials(example, "EXAMPLE", privateKey, 100);
    const { Statement } = JSON.parse(decode(jar["CloudFront-Policy"]));
    assert.deepEqual(Statement, [
        { Resource: example + "/*", Condition: { DateLessThan: { "AWS:EpochTime": 100 } } },
    ]);
});

test("reject an origin with an unrelated suffix", () => {
    assert.throws(() => credentials(example + ".example.org", "EXAMPLE", privateKey, 100));
});
