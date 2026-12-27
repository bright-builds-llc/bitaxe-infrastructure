import assert from "node:assert/strict";

export function profile(name = "current") {
  switch (name) {
    case "current":
      return {
        archive: "relay-a3dcac6c",
        imageCommit: "a3dcac6cad23bbaf139714503a17694331fb3824",
        application: "7a791f70956fa2f1bf8f12b1bb20fc5d827ce84c9630293570ece9a1432d848e",
        elf: "a131d815d1e9474116bf67fe7b4e66fde4e08ba374ff49b29492023cbd9009d3",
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
