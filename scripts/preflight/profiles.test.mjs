import assert from "node:assert/strict";
import { test } from "node:test";
import { profile, selectWorkers, verifyImage, verifyIssuer } from "./profiles.mjs";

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

test("M4 explicitly admits the private system-font image and preserves the prior profile", () => {
  // Arrange
  const m4 = profile("m4-gamma");
  const current = profile();
  const manifest = new Map([
    ["esp-miner.bin", m4.application],
    ["esp-miner.elf", m4.elf],
  ]);

  // Act and Assert
  verifyImage(m4, manifest);
  assert.equal(m4.board, "601");
  assert.notEqual(m4.imageCommit, current.imageCommit);
  assert.throws(() => verifyImage(current, manifest));
  assert.throws(() => verifyImage(m4, new Map(manifest).set("esp-miner.bin", current.application)));
  assert.throws(() => verifyImage(m4, new Map(manifest).set("esp-miner.elf", current.elf)));
  assert.throws(() => profile("m4"));
});

test("M4 narrows the verified list to one Gamma without changing the source configuration", () => {
  // Arrange
  const m4 = profile("m4-gamma");
  const gamma = { workerId: "bitaxe-601", maybeBoard: { model: "bitaxe-gamma", revision: "601" } };
  const ultra = { workerId: "bitaxe-205", maybeBoard: { model: "bitaxe-ultra", revision: "205" } };
  const config = {
    workers: [ultra, gamma],
    worker: { expectedAppElfSha256: m4.elf, expectedFirmwareSourceCommit: m4.imageCommit },
  };

  // Act
  const page = selectWorkers(config, m4);

  // Assert
  assert.deepEqual(page.workers, [gamma]);
  assert.deepEqual(config.workers, [ultra, gamma]);
  assert.equal(selectWorkers(config, profile()), config);
  for (const changes of [
    { workers: [ultra] },
    { workers: [gamma, gamma] },
    { workers: [{ ...gamma, workerId: "bitaxe-205" }] },
    { worker: { ...config.worker, expectedFirmwareSourceCommit: profile().imageCommit } },
    { worker: { ...config.worker, expectedAppElfSha256: profile().elf } },
    { maybeStandardWorker: {} },
    { maybeManagementRenewal: true },
  ]) {
    assert.throws(() => selectWorkers({ ...config, ...changes }, m4));
  }
});

test("the shared heartbeat application only offers the Ultra in its private profile", () => {
  // Arrange
  const ultra = profile("m4-ultra");
  const gamma = profile("m4-gamma");
  const worker = { expectedAppElfSha256: ultra.elf, expectedFirmwareSourceCommit: ultra.imageCommit };
  const models = [
    { workerId: "bitaxe-601", maybeBoard: { model: "bitaxe-gamma", revision: "601" } },
    { workerId: "bitaxe-205", maybeBoard: { model: "bitaxe-ultra", revision: "205" } },
  ];
  const config = { workers: models, worker };
  const manifest = new Map([["esp-miner.bin", ultra.application], ["esp-miner.elf", ultra.elf]]);

  // Act
  const selected = selectWorkers(config, ultra);

  // Assert
  verifyImage(ultra, manifest);
  assert.deepEqual(selected.workers, [models[1]]);
  assert.equal(config.workers.length, 2);
  assert.throws(() => verifyImage(gamma, manifest));
  assert.throws(() => selectWorkers(config, gamma));
  assert.throws(() => selectWorkers(config, { ...ultra, board: "601" }));
  assert.throws(() => selectWorkers({ ...config, workers: [models[0]] }, ultra));
  assert.throws(() => selectWorkers({ ...config, workers: [models[1], models[1]] }, ultra));
  assert.throws(() => selectWorkers({ ...config, maybeManagementRenewal: true }, ultra));
  assert.throws(() => selectWorkers({ ...config, maybeStandardWorker: {} }, ultra));
});

test("heartbeat Gamma selects its signed 601 capability independently from both older previews", () => {
  // Arrange
  const selected = profile("m4-gamma-heartbeat");
  const gamma = { workerId: "bitaxe-601", maybeBoard: { model: "bitaxe-gamma", revision: "601" } };
  const ultra = { workerId: "bitaxe-205", maybeBoard: { model: "bitaxe-ultra", revision: "205" } };
  const worker = {
    expectedAppElfSha256: selected.elf,
    expectedFirmwareSourceCommit: selected.imageCommit,
  };
  const config = { worker, workers: [gamma, ultra] };

  // Act
  const result = selectWorkers(config, selected);

  // Assert
  assert.deepEqual(result.workers, [gamma]);
  assert.equal(selected.imageCommit, profile("m4-ultra").imageCommit);
  assert.notEqual(selected.imageCommit, profile("m4-gamma").imageCommit);
  assert.throws(() => selectWorkers(config, { ...selected, board: "205" }));
  assert.throws(() => selectWorkers(config, { ...selected, application: "a".repeat(64) }));
  assert.throws(() => selectWorkers({ ...config, worker: { ...worker, expectedAppElfSha256: "a".repeat(64) } }, selected));
  assert.throws(() => selectWorkers({ ...config, workers: [ultra] }, selected));
  assert.throws(() => selectWorkers({ ...config, workers: [gamma, gamma] }, selected));
  assert.throws(() => selectWorkers({ ...config, workers: [{ ...gamma, maybeBoard: { ...gamma.maybeBoard, model: "bitaxe-ultra" } }] }, selected));
});
