import assert from "node:assert/strict";
import { test } from "node:test";
import { profile, verifyImage, verifyIssuer } from "./profiles.mjs";

test("the default relay archive rejects both historical build artifacts", () => {
  // Arrange
  const current = profile();
  const old = profile("historical");
  const manifest = (bin, elf) =>
    new Map([
      ["esp-miner.bin", bin],
      ["esp-miner.elf", elf],
    ]);

  // Act and Assert
  assert.equal(current.archive, "relay-29d40bce");
  verifyImage(current, manifest(current.application, current.elf));
  verifyImage(old, manifest(old.application, old.elf));
  assert.throws(() => verifyImage(current, manifest(old.application, current.elf)));
  assert.throws(() => verifyImage(current, manifest(current.application, old.elf)));
  assert.throws(() => profile("latest"));
});

test("issuer and key pinning reject key substitution even under the original key ID", () => {
  // Arrange
  const issuer = "isolated-regtest";
  const key = { kid: "isolated-regtest-only", x: "fixture" };
  const trust = { workLeaseAuthority: { issuer, keys: [key] } };

  // Act and Assert
  verifyIssuer(trust, { issuer, ...key });
  assert.throws(() => verifyIssuer(trust, { issuer: "other", ...key }));
  assert.throws(() => verifyIssuer(trust, { issuer, ...key, x: "different" }));
  assert.throws(() => verifyIssuer(trust, { issuer, ...key, kid: "other" }));
});
