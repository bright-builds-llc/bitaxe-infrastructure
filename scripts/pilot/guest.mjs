// The only allowed page is the public, stripped software fixture. No staging JWKS.
import assert from "node:assert/strict";
import { networkInterfaces } from "node:os";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

export function sandboxPage(publicKeys) {
  assert.deepEqual(Object.keys(networkInterfaces()), ["lo"]);
  assert.equal(readFileSync("/run/bwg-chain", "utf8").trim(), "regtest");
  assert(Array.isArray(publicKeys) && publicKeys.length > 0);
  const encoded = readFileSync(".codex/preflight/page.json");
  assert.equal(
    createHash("sha256").update(encoded).digest("hex"),
    "0ae23894730b3b52f3ed8d8338e9a1e05aa6a262816c69cdbcdf68eaf06f0b13",
  );
  const page = JSON.parse(encoded);
  assert.deepEqual(page.authorityTrust.trustedKeys, []);
  page.authorityTrust.trustedKeys = publicKeys;
  return page;
}
