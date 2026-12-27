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
  assert.equal(current.archive, "relay-a3dcac6c");
  verifyImage(current, manifest(current.application, current.elf));
  const prior = manifest(
    "c0f6d8f2970dc8524765ae4861f429b2fd0b2d6f5d441c36f31f79ffab0444be",
    "e4c1dde8436c5f8e83a832676f8927adc8b88f2c360c8295f7c4a53a2428a1bc",
  );
  assert.throws(() => verifyImage(current, prior));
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
