// Build a hardware-capable *test* page from pinned public inputs. Never generate a key.
import { readFileSync as read, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { buildPageConfig } from "../../../bitaxe-turnstile-system/scripts/gate-deployment-page-config.ts";
import { verifyWorkerControllerCapability } from "../../../bitaxe-turnstile-system/web/worker-controller.ts";
import { WORKER_SERIAL_MANIFEST } from "../../../bitaxe-turnstile-system/web/worker-serial.ts";
import { parseWorkerDeploymentTrust } from "../../../bitaxe-turnstile-system/web/worker-deployment-trust.ts";

import { m4Page } from "./m4.mjs";
import { profile, selectWorkers, verifyImage, verifyIssuer } from "./profiles.mjs";

const root = ".codex/preflight/";
const firmware = "../bitaxe-esp-miner-c";
const selected = profile(process.env.BWG_PREVIEW_PROFILE);
const { imageCommit } = selected;
const offline = selected.inventory !== undefined;
const workspace = firmware + "/build/" + selected.archive;
const source = offline ? workspace + "/" + selected.sourceDirectory : firmware;
const archive = offline ? workspace + "/private/" : firmware + "/build/m2/" + selected.archive + "/";
const gateCommit =
  selected.archive === "isolated-preflight"
    ? "058b913d326991b3c65d6eb74603af880ce2b986"
    : read("scripts/staging/build-gate", "utf8").match(/^revision=([a-f0-9]{40})$/m)?.[1];
assert(gateCommit);
const origin = "https://regtest.bitaxe.brightbuildsllc.us";
const json = (path) => JSON.parse(read(path, "utf8"));
const pinned = (file) =>
  execFileSync("git", ["--no-replace-objects", "-C", source, "show", imageCommit + ":reference/trust/" + file]);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const git = (...args) =>
  execFileSync("git", ["-C", "../bitaxe-turnstile-system", ...args], { encoding: "utf8" }).trim();
export async function admittedPage(publicKeys, live) {
  assert.equal(git("rev-parse", "HEAD"), gateCommit, "Wrong Gate revision");
  assert.equal(
    git("status", "--porcelain", "--", "reference", "web", "scripts", "conformance", "src", "migrations"),
    "",
  );
  if (offline) {
    assert.equal(gateCommit, "b1ba3562b62fc9c1da7b4ffc7b388982a5bacaf0");
    assert.equal(hash(read(archive + "SHA256SUMS")), selected.inventory);
    execFileSync("python3", [
      "-IB", firmware + "/tools/third_party_notices.py",
      "--build-dir", workspace + "/build", "--web-dir", workspace + "/tree/main/http_server/axe-os",
      "--verify-offline-archive", archive, "--commit", imageCommit, "--source-url", "../SOURCE.tar",
      "--source-sha256", selected.source, "--inventory-sha256", selected.inventory,
    ], { stdio: "pipe", timeout: 60000 });
  }
  assert.equal(read(archive + "COMMIT", "utf8").trim(), imageCommit);
  const sha256Sums = read(archive + "SHA256SUMS", "utf8");
  const manifest = new Map(
    sha256Sums
      .trim()
      .split("\n")
      .map((l) => l.split("  ").reverse()),
  );
  verifyImage(selected, manifest);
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
  verifyIssuer(trust, live);
  const config = buildPageConfig({
    origin,
    publicKeys,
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
  return selectWorkers(config, selected);
}

if (import.meta.main) {
  const config = await admittedPage(json(root + "jwks.json"), json(root + "live.json"));
  const action = process.env.BWG_M4_ACTION;
  if (!selected.requiresAction) assert(action === undefined, "Action requires m4-gamma-heartbeat");
  const page = selected.requiresAction ? m4Page(config, action) : { ...config, maybeManagementSignup: true };
  writeFileSync(root + "page.json", JSON.stringify(page), {
    mode: 0o600,
  });
  console.log("Both signed capabilities and the supplied isolated lease key match.");
}
