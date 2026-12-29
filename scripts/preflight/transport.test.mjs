import { test } from "node:test";
import { profile } from "./profiles.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const host = readFileSync(new URL("./transport-host", import.meta.url), "utf8");
const mock = readFileSync(new URL("./transport-mock.mjs", import.meta.url));
const historical = "058b913d326991b3c65d6eb74603af880ce2b986";
const pool = Buffer.from("test bundle");
const digest = createHash("sha256").update(pool).digest("hex");

function fixture(t, revision = "a".repeat(40)) {
  const home = mkdtempSync(join(tmpdir(), "test-transport-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, "bin");
  const runtime = join(home, "runtime");
  const write = (name, body) => writeFileSync(join(runtime, name), body);
  const read = (name) => readFileSync(join(runtime, name), "utf8");
  const events = () => readFileSync(join(home, "events"), "utf8");
  mkdirSync(bin);
  mkdirSync(join(runtime, "bitcoin-31.1", "bin"), { recursive: true });
  symlinkSync(process.execPath, join(bin, "node"));
  for (const name of ["cat", "grep", "cut", "tr", "jq", "mv", "chmod", "unlink"]) {
    symlinkSync(execFileSync("which", [name], { encoding: "utf8" }).trim(), join(bin, name));
  }
  for (const name of ["docker", "flock", "curl", "ss", "openssl", "sleep", "install", "sed", "base64", "sha256sum"]) {
    writeFileSync(join(bin, name), mock, { mode: 0o700 });
  }
  writeFileSync(join(runtime, "bitcoin-31.1/bin/bitcoin-cli"), mock, { mode: 0o700 });
  writeFileSync(join(home, "chain"), "regtest");
  writeFileSync(join(home, "events"), "");
  write("front.env", "");
  write("hostname", "regtest.bitaxe.brightbuildsllc.us");
  write("gate.revision", revision);
  write("miner.address", "bcrt1qm");
  write("service.address", "bcrt1qs");
  write("management.env", "MAIL_MODE=local\nBWG_RENEWAL_ORIGIN=http://127.0.0.1:3001\n");
  write("reference-service.env", "BWG_RENEWAL_STARTS=0\nBWG_SPLIT_NETWORK=regtest\nBWG_RENEWAL_URL=http://127.0.0.1:8787/api/internal/renewals\n");
  write("gate-authority.env", "BWG_ALLOWED_ACTION_POLICIES=account-creation.standard.v1,subscription_renewal_v1\n");
  write("pool-adapter.env", "BWG_SPLIT_NETWORK=regtest\nBWG_SPLIT_BPS=210\n");
  const config = { authorityTrust: "test", provenance: { appVersion: revision }, workers: [
    { maybeBoard: { revision: "601" } }, { maybeBoard: { revision: "205" } },
  ] };
  write("page.json", JSON.stringify(config));
  // Pin the command double's own test bytes instead of loading a real mining fixture in CI.
  const body = host.replace("cd /opt/bitaxe", 'cd "$MOCK_HOME"')
    .replace("faf0de8be04c2b557eacb22dad0613ba650393107c11a7f29b5605afdda0f2e3", digest);
  assert.ok(body !== host && !body.includes("/opt/bitaxe"));
  function run(operation, changes = {}, ok = true) {
    const child = spawnSync("/bin/bash", ["-c", body], {
      cwd: home,
      env: {
        PATH: bin, MOCK_HOME: home, operation, board: "601", profile: "current",
        page: Buffer.from(JSON.stringify(config)).toString("base64"), pool: pool.toString("base64"),
        digest, ...changes,
      },
      timeout: 15_000,
      encoding: "utf8",
    });
    assert.ifError(child.error);
    assert.equal(child.status === 0, ok, child.stderr);
  }
  return { run, write, read, events, config };
}

test("earned preview serves only the selected worker and drains before restoring CPU", (t) => {
  // Arrange
  const { run, read, events } = fixture(t);
  // Act
  run("earned", { board: "205" });
  const page = JSON.parse(read("preview.json"));
  run("close");
  // Assert
  assert.equal(page.maybeManagementRenewal, true);
  assert.deepEqual(page.workers, [{ maybeBoard: { revision: "205" } }]);
  assert.match(events(), /stop .*hydrapool[\s\S]+run bitaxe-preview-reference/);
  assert.match(events(), /start bitaxe-reference-service\nexpiry check\nexpiry check\nstart bitaxe-hydrapool/);
});

test("refuses stale revisions, wrong bundles, unsupported boards and disabled renewal before switching", (t) => {
  // Arrange
  const { run, write, events, config } = fixture(t);
  // Act
  run("earned", { digest: "0".repeat(64) }, false);
  run("earned", { board: "999" }, false);
  run("earned", { STALE_REFERENCE: "1" }, false);
  run("earned", { profile: "historical" }, false);
  write("management.env", "MAIL_MODE=local\n");
  run("earned", {}, false);
  config.provenance.appVersion = historical;
  run("open", {}, false);
  // Assert
  assert.equal(events(), "");
});

test("a failed expiry query leaves ordinary mining stopped and allows safe retry", (t) => {
  // Arrange
  const { run, read, events } = fixture(t);
  run("earned");
  // Act
  run("close", { FAIL_SQL: "1" }, false);
  // Assert
  assert.equal(read("preview.active").trim(), "earned");
  assert.doesNotMatch(events(), /start bitaxe-hydrapool/);
  run("close");
  assert.match(events(), /start bitaxe-hydrapool/);
});

test("historical profile keeps the reject-all flow without a renewal page", (t) => {
  // Arrange
  const { run, read, events } = fixture(t, historical);
  // Act
  run("open", { profile: "historical" });
  run("close");
  // Assert
  assert.equal(JSON.parse(read("preview.json")).maybeManagementRenewal, undefined);
  assert.doesNotMatch(events(), /run bitaxe-preview-reference/);
  assert.match(events(), /start bitaxe-hydrapool/);
});

for (const [name, model, board, peer] of [
  ["m4-gamma", "bitaxe-gamma", "601", "205"],
  ["m4-ultra", "bitaxe-ultra", "205", "601"],
]) {
  test(name + " requires matching board, source and ELF and reject-all mode before switching", (t) => {
    // Arrange
    const { run, config, events, read } = fixture(t, "b1ba3562b62fc9c1da7b4ffc7b388982a5bacaf0");
    const selected = profile(name);
    const page = {
      ...config,
      workers: [{ workerId: "bitaxe-" + board, maybeBoard: { model, revision: board } }],
      worker: {
        expectedFirmwareSourceCommit: selected.imageCommit,
        expectedAppElfSha256: selected.elf,
      },
      maybeManagementSignup: true,
    };
    const encode = (p) => Buffer.from(JSON.stringify(p)).toString("base64");
    const valid = { profile: name, board, page: encode(page) };

    // Act and Assert
    run("earned", valid, false);
    run("open", { ...valid, board: peer }, false);
    run("open", { ...valid, STALE_REFERENCE: "1" }, false);
    run("open", { ...valid, digest: "0".repeat(64) }, false);
    for (const changes of [
      { workers: config.workers },
      { workers: [{ ...page.workers[0], workerId: "bitaxe-" + peer }] },
      { worker: { ...page.worker, expectedAppElfSha256: "1".repeat(64) } },
      { worker: { ...page.worker, expectedFirmwareSourceCommit: "b".repeat(40) } },
      { maybeManagementRenewal: true },
      { maybeStandardWorker: {} },
    ]) {
      run("open", { ...valid, page: encode({ ...page, ...changes }) }, false);
    }
    assert.doesNotMatch(events(), /stop bitaxe-front/);
    run("open", valid);
    assert.deepEqual(JSON.parse(read("preview.json")), page);
    assert.doesNotMatch(events(), /run bitaxe-preview-reference/);
    run("close");
    assert.match(events(), /start bitaxe-hydrapool/);
  });
}
