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
    // Private trial only. Keep the previously admitted release as the default.
    case "m4-gamma":
      return {
        archive: "m4-offline-75de2736",
        sourceDirectory: "offline",
        board: "601",
        imageCommit: "4b9a32b15f4e58a006a72cfae83ad1b316435e4e",
        application: "28fa3d300b1d62282451f998cb2ec08e786f8497a57dbc96897c266e0604d5f5",
        elf: "a9b4de033e6abebacf1b2c458552f837d65f195c4a630a3003835259d0c0fef0",
        source: "25beb2ebfaaa02a115c7f223d3694b0336a3ef235ca36012c06978d94f764f09",
        inventory: "03eb675b85b984ab34d2864cf4960bfafc1e4ec5ade7c5434c1ac199a716734b",
      };
    case "m4-gamma-heartbeat":
      return { ...profile("m4-ultra"), board: "601", requiresAction: true };
    case "m4-ultra":
      return {
        archive: "heartbeat-arms",
        sourceDirectory: "tree",
        board: "205",
        imageCommit: "3ad35c65a7ae9c082ebd10031cf678463a8d645a",
        application: "d2d5b9c9536b4fa27022cdf2ac6e384d02b91c191fa9d30a6df253414a211226",
        elf: "edf7491084a05d8da8f8f148ef6b2fc5fa7bf69603ce4897a5aa6ea27d274a59",
        source: "ef76bc8341f0126d951b81dfd141b4b9a702cb33668befa848c4ffa2e9b6bbda",
        inventory: "1381af5cd7922ecb65182dc43772215f32193b1059a622dcdaf530e311609a01",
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

/** Narrow the page only after checking both signed capabilities in the dual-board image. */
export function selectWorkers(config, selected) {
  if (!selected.board) return config;
  const gamma = selected.board === "601";
  const name = selected.requiresAction ? "m4-gamma-heartbeat" : gamma ? "m4-gamma" : "m4-ultra";
  assert.deepEqual(selected, profile(name), "Unexpected board/image pair");
  assert.equal(config.worker.expectedFirmwareSourceCommit, selected.imageCommit);
  assert.equal(config.worker.expectedAppElfSha256, selected.elf);
  const workers = config.workers.filter((worker) => worker.maybeBoard?.revision === selected.board);
  assert.equal(workers.length, 1, "Expected exactly one selected board");
  assert.equal(workers[0].maybeBoard.model, gamma ? "bitaxe-gamma" : "bitaxe-ultra");
  assert.equal(workers[0].workerId, "bitaxe-" + selected.board);
  assert(!("maybeStandardWorker" in config) && !("maybeManagementRenewal" in config));
  return { ...config, workers };
}
