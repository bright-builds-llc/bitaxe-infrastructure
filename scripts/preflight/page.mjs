// Build a hardware-capable *test* page from pinned public inputs. Never generate a key.
import { readFileSync as read, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { buildPageConfig } from "../../../bitaxe-turnstile-system/scripts/gate-deployment-page-config.ts";
import { verifyWorkerControllerCapability } from "../../../bitaxe-turnstile-system/web/worker-controller.ts";
import { WORKER_SERIAL_MANIFEST } from "../../../bitaxe-turnstile-system/web/worker-serial.ts";
import { parseWorkerDeploymentTrust } from "../../../bitaxe-turnstile-system/web/worker-deployment-trust.ts";

const root = ".codex/preflight/";
const firmware = "../bitaxe-esp-miner-c";
const archive = firmware + "/build/m2/isolated-preflight/";
const gateCommit = "058b913d326991b3c65d6eb74603af880ce2b986";
const imageCommit = "2b43b3897df0148eb119d4ca836c17a270ed15b2";
const origin = "https://regtest.bitaxe.brightbuildsllc.us";
const json = (path) => JSON.parse(read(path, "utf8"));
const pinned = (file) =>
  execFileSync("git", ["-C", firmware, "show", imageCommit + ":reference/trust/" + file]);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const git = (...args) =>
  execFileSync("git", ["-C", "../bitaxe-turnstile-system", ...args], { encoding: "utf8" }).trim();
assert.equal(git("rev-parse", "HEAD:web"), git("rev-parse", gateCommit + ":web"));
assert.equal(git("rev-parse", "HEAD:scripts"), git("rev-parse", gateCommit + ":scripts"));
assert.equal(git("rev-parse", "HEAD:conformance"), git("rev-parse", gateCommit + ":conformance"));
assert.equal(git("status", "--porcelain", "--", "web", "scripts", "conformance"), "");
assert.equal(read(archive + "COMMIT", "utf8").trim(), imageCommit);
const sha256Sums = read(archive + "SHA256SUMS", "utf8");
const manifest = new Map(
  sha256Sums
    .trim()
    .split("\n")
    .map((l) => l.split("  ").reverse()),
);
for (const name of [
  "esp-miner.elf",
  "esp-miner.bin",
  "public-trust/trust.json",
  "public-trust/capability-601.json",
  "public-trust/capability-205.json",
]) {
  assert.equal(hash(read(archive + name)), manifest.get(name), name);
}
const binary = read(archive + "esp-miner.bin");
assert(binary.includes(Buffer.from(origin.slice(8) + "\0")));
assert.equal(binary.subarray(176, 208).toString("hex"), manifest.get("esp-miner.elf"));
for (const file of ["trust.json", "capability-601.json", "capability-205.json"]) {
  const data = read(archive + "public-trust/" + file);
  assert(binary.includes(data), "public input missing from firmware");
  assert(data.equals(read(root + "trust/" + file)), "simulator trust input differs from built firmware");
}
const trust = parseWorkerDeploymentTrust(json(archive + "public-trust/trust.json"));
const owner = JSON.parse(pinned("trust.json"));
assert.deepEqual(trust.updateAuthority, owner.updateAuthority);
const live = json(root + "live.json");
assert.equal(live.issuer, "isolated-regtest");
assert.equal(live.kid, "isolated-regtest-only");
assert.equal(trust.workLeaseAuthority.issuer, live.issuer);
assert.deepEqual(
  trust.workLeaseAuthority.keys.map(({ kid, x }) => ({ kid, x })),
  [{ kid: live.kid, x: live.x }],
);
const config = buildPageConfig({
  origin,
  publicKeys: json(root + "jwks.json"),
  ownerTrust: trust,
  imageCommit,
  sha256Sums,
  gateCommit,
});
for (const worker of config.workers) {
  const file = "capability-" + worker.maybeBoard.revision + ".json";
  const bytes = read(archive + "public-trust/" + file);
  assert(bytes.equals(pinned(file)));
  const verified = await verifyWorkerControllerCapability(
    JSON.parse(bytes),
    WORKER_SERIAL_MANIFEST,
    trust.updateAuthority.keys,
  );
  assert.deepEqual(verified.board, { ...worker.maybeBoard, usbTransport: "web_serial" });
}
writeFileSync(root + "page.json", JSON.stringify({ ...config, maybeManagementSignup: true }), {
  mode: 0o600,
});
console.log("Both signed board capabilities and the live isolated public lease key match.");
