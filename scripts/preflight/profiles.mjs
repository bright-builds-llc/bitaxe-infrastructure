import assert from "node:assert/strict";

export function profile(name = "current") {
  switch (name) {
    case "current":
      return {
        archive: "relay-29d40bce",
        imageCommit: "29d40bceb4e80b503b5db582087f03cbf0f05063",
        application: "c0f6d8f2970dc8524765ae4861f429b2fd0b2d6f5d441c36f31f79ffab0444be",
        elf: "e4c1dde8436c5f8e83a832676f8927adc8b88f2c360c8295f7c4a53a2428a1bc",
      };
    case "historical":
      return {
        archive: "isolated-preflight",
        imageCommit: "2b43b3897df0148eb119d4ca836c17a270ed15b2",
        application: "03a7cf92ef1fe2b093b8e103704fd7d19a6b405e8d9064682dc5a631a3377844",
        elf: "ebd5357e7a912172d6e07e0c3d971536072f65400898b465eb517c5ac1cf0447",
      };
    default:
      throw new Error("Unknown preview profile");
  }
}

export function verifyImage(selected, manifest) {
  assert.equal(manifest.get("esp-miner.bin"), selected.application, "Unexpected application");
  assert.equal(manifest.get("esp-miner.elf"), selected.elf, "Unexpected ELF");
}

export function verifyIssuer(trust, live) {
  assert.equal(live.issuer, "isolated-regtest");
  assert.equal(live.kid, "isolated-regtest-only");
  assert.equal(trust.workLeaseAuthority.issuer, live.issuer);
  assert.deepEqual(
    trust.workLeaseAuthority.keys.map(({ kid, x }) => ({ kid, x })),
    [{ kid: live.kid, x: live.x }],
  );
}
