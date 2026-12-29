// Optional offline integration check. Export only the reviewed public software fixture on request.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { admittedPage } from "./page.mjs";
import { m4Action, m4Page } from "./m4.mjs";

assert.equal(process.env.BWG_PREVIEW_PROFILE, "m4-gamma-heartbeat");
const keys = await Bun.file(".codex/preflight/jwks.json").json();
const live = await Bun.file(".codex/preflight/live.json").json();
const page = await admittedPage(keys, live);
assert.deepEqual(page.workers.map((worker) => worker.workerId), ["bitaxe-601"]);
const different = live.x.startsWith("A") ? "B" : "A";
await assert.rejects(admittedPage(keys, { ...live, x: different + live.x.slice(1) }));

const mutations = [
  (input) => { input.worker.expectedAppElfSha256 = "1".repeat(64); },
  (input) => { input.workers[0].maybeBoard.model = "bitaxe-ultra"; },
  (input) => { input.workers[0].workerId = "bitaxe-205"; },
  (input) => { input.worker.trustedUpdateKeys[0].x = "A".repeat(43); },
  (input) => { input.authorityTrust.issuer = "https://other.invalid"; },
  (input) => { input.authorityTrust.trustedKeys = []; },
  (input) => { input.authorityTrust.trustedKeys[0].d = "forbidden"; },
  (input) => { input.authorityTrust.trustedKeys[0].alg = "untrusted"; },
  (input) => { input.provenance.appVersion = "f".repeat(40); },
  (input) => { input.maybeStandardWorker = {}; },
  (input) => { input.maybeManagementSignup = true; },
];

for (const action of ["signup", "renewal"]) {
  const selected = m4Page(page, action);
  assert.equal(selected.maybeManagementSignup, action === "signup" ? true : undefined);
  assert.equal(selected.maybeManagementRenewal, action === "renewal" ? true : undefined);
  assert.equal(selected.clientSafetyCeiling, String(m4Action(action).budget));
  assert.equal(selected.claimantWorkCeiling, selected.clientSafetyCeiling);
  assert.throws(() => m4Page(selected, action === "signup" ? "renewal" : "signup"));
  for (const mutate of mutations) {
    const changed = structuredClone(page);
    mutate(changed);
    assert.throws(() => m4Page(changed, action));
  }
}
for (const invalid of ["", "both", "signup,renewal", undefined, null]) {
  assert.throws(() => m4Page(page, invalid));
}
console.log("Verified the archived Gamma heartbeat page, both action limits and admission refusals.");

if (process.argv.length > 2) {
  const [, , option, directory] = process.argv;
  assert(process.argv.length === 4 && option === "--export" && directory);
  const fixture = structuredClone(page);
  fixture.authorityTrust.trustedKeys = [];
  mkdirSync(directory, { mode: 0o700 });
  mkdirSync(join(directory, "trust"), { mode: 0o700 });
  const options = { flag: "wx", mode: 0o600 };
  writeFileSync(join(directory, "page.json"), JSON.stringify(fixture), options);
  for (const name of ["trust.json", "capability-601.json", "capability-205.json"]) {
    writeFileSync(join(directory, "trust", name), readFileSync(join(".codex/preflight/trust", name)), options);
  }
}
