// Real-work admission only. No cluster credentials, threshold injector or scaled worker imports.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { sessionTerms, stagedLimits } from "./pool-earned-work.mjs";
import { startVerifier } from "./pool-earned-server.mjs";

// SHA-256 of the canonical admittedPage output with only the rotating Gate pass keys removed.
// The issuer, USB filter, signed-image pins, update keys, Gamma and Gate revision remain covered.
const pageDigest = "8054167232ea797493107edce0bed4b138e09e5632b98c7156a0c54ef305ccb9";
const sha = (data) => createHash("sha256").update(data).digest("hex");
const used = new Set();
const fixed = stagedLimits("601");
const shareWork = Number((1n << 256n) / (fixed.target + 1n));

/** Map one explicit operator action to its Gate policy and fixed Gamma share boundary. */
export function m4Action(action) {
  assert(action === "signup" || action === "renewal", "Choose signup or renewal");
  const signup = action === "signup";
  const budget = 2 ** (signup ? 44 : 46);
  return Object.freeze({
    action,
    policy: signup ? "account-creation.standard.v1" : "subscription_renewal_v1",
    budget,
    difficulty: fixed.difficulty,
    shareWork,
    shares: Math.ceil(budget / shareWork),
  });
}

function canonical(_, value) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]));
  }
  return value;
}

/** Select one action from a verified raw heartbeat page, never from another action's output. */
export function m4Page(page, action) {
  const { budget } = m4Action(action);
  const clean = structuredClone(page);
  const keys = clean.authorityTrust.trustedKeys;
  clean.authorityTrust.trustedKeys = [];
  assert.equal(sha(JSON.stringify(clean, canonical)), pageDigest, "Unexpected Gamma heartbeat page");
  assert(Array.isArray(keys) && keys.length === 1, "Expected one fresh Gate signing key");
  const [key] = keys;
  assert.deepEqual(Object.keys(key).sort(), ["alg", "crv", "key_ops", "kid", "kty", "use", "x"]);
  assert(key.kty === "OKP" && key.crv === "Ed25519" && key.alg === "Ed25519" && key.use === "sig");
  assert.deepEqual(key.key_ops, ["verify"]);
  assert(typeof key.kid === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(key.kid));
  assert(typeof key.x === "string" && key.x.length === 43 && Buffer.from(key.x, "base64url").toString("base64url") === key.x);
  clean.authorityTrust.trustedKeys = keys;
  clean.claimantWorkCeiling = clean.clientSafetyCeiling = String(budget);
  if (action === "signup") clean.maybeManagementSignup = true;
  else clean.maybeManagementRenewal = true;
  return clean;
}

/** A fresh loopback-only verifier. The owning Gate adapter binds the sole job to its challenge. */
export async function listenM4(settings, maybeReport) {
  assert.deepEqual(Object.keys(settings).sort(), ["action", "minerAddress", "password", "serviceAddress"]);
  const { action, policy, budget } = m4Action(settings.action);
  const terms = sessionTerms(settings);
  const fingerprint = sha(terms.password);
  assert(!used.has(fingerprint), "Use a new upstream credential for every run");
  used.add(fingerprint);
  return startVerifier(terms, { ...fixed, port: 0, action, policy, budget, singleSession: true }, maybeReport);
}

/** Require the exact first crossing, including the last complete share. Never transfer excess. */
export function verifyM4Report(action, stats) {
  const spec = m4Action(action);
  assert.equal(stats.action, action);
  assert.equal(stats.policy, spec.policy);
  assert.equal(stats.budget, spec.budget);
  assert.equal(stats.difficulty, spec.difficulty);
  assert.equal(stats.terminal, "complete");
  assert.equal(stats.sessions, 1);
  assert.equal(stats.accepted, spec.shares);
  assert.equal(stats.expectedHashes, spec.shares * spec.shareWork);
  assert(Number.isSafeInteger(stats.rejected) && stats.rejected >= 0);
  return stats;
}
