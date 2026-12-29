// Disposable application processes. All listeners and databases are on loopback.
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { createServer } from "node:net";
import { generateGateDeploymentKeys } from "../../../../bitaxe-turnstile-system/scripts/gate-deployment-keys";
import { buildSimulators } from "../../preflight/build-simulator.mjs";
import { listenSoftware } from "../../preflight/pool-earned-software.mjs";
import { listen } from "../../preflight/pool-gated.mjs";
import { payoutScript, hostname, endpoint } from "../worker.mjs";
import { coordinatedDrill, verifyPartialWork } from "./restore.mjs";
import { independence, stopGate } from "./independence.mjs";
import { journeyFleet } from "./journey-fleet.mjs";
import { localFleet } from "./fleet.mjs";

const sandbox = process.env.M4_SANDBOX === "isolated";
const interruption = process.argv[2] === "--interruption";
if (interruption) assert(sandbox, "The interruption drill requires the isolated guest");
const tmp = process.env.M3_TMP;
const gate = "../bitaxe-turnstile-system";
const origin = "https://" + hostname;
const { PGPORT, PGUSER, PGPASSWORD, BWG_TEST_EXECUTABLE } = process.env;
assert(/^m3_[0-9a-f]{32}$/.test(PGUSER) && /^\d+$/.test(PGPORT) && /^\/tmp\/fleet-m3\.\w+$/.test(tmp));
const database = (role) =>
  "postgres://" + PGUSER + ":" + PGPASSWORD + "@127.0.0.1:" + PGPORT + "/" + (sandbox ? "regtest" : PGUSER) + "_" + role;
const secret = () => randomBytes(32).toString("base64url");
const addr = (port) => "127.0.0.1:" + port;
const url = (port) => "http://" + addr(port);
const ports = new Set();
async function port() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const value = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  if (ports.has(value)) return port();
  ports.add(value);
  return value;
}
const children = [];
const restartable = [];
function role(binary, vars, ...args) {
  const proc = Bun.spawn([binary, ...args], {
    cwd: binary === "bun" ? tmp : gate,
    env: { PATH: process.env.PATH, ...vars },
    // Expected forwarding failures contain challenge paths. Keep the fixture trace on private tmpfs.
    stderr: interruption && binary === "bun" ? Bun.file(tmp + "/front.log") : "inherit",
    stdout: "ignore",
  });
  if (["target/debug/gate-authority", "target/debug/pool-adapter"].includes(binary)) {
    restartable.push({ proc, restart: () => role(binary, vars, ...args) });
  }
  children.push(proc);
  return proc;
}
const keys = await generateGateDeploymentKeys();
const jwks = JSON.stringify(keys.publicKeys);
const kid = "isolated-regtest-only";
const issuer = "isolated-regtest";
const seed = randomBytes(32);
const key = createPrivateKey({
  type: "pkcs8",
  format: "der",
  key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]),
});
const { x } = createPublicKey(key).export({ format: "jwk" });
const management = "../bitaxe-worker-management";
async function rehearsalPage() {
  if (sandbox) {
    assert(BWG_TEST_EXECUTABLE);
    assert.equal((await Bun.file("/run/bwg-chain").text()).trim(), "regtest");
    return (await import("../../pilot/guest.mjs")).sandboxPage(keys.publicKeys);
  }
  const pinned = (await Bun.file("scripts/staging/prepare").text()).match(/^revision=([a-f0-9]{40})$/m)?.[1];
  const git = (...args) => execFileSync("git", ["-C", management, ...args], { encoding: "utf8" }).trim();
  assert.equal(git("rev-parse", "HEAD"), pinned, "Unexpected management revision");
  assert.equal(git("status", "--porcelain", "--", "src", "web", "test"), "");
  const { admittedPage } = await import("../../preflight/page.mjs");
  return admittedPage(keys.publicKeys, await Bun.file(".codex/preflight/live.json").json());
}
const page = await rehearsalPage();
await buildSimulators(page, tmp + "/", { kid, x });
const serviceAddress = "bcrt1q" + "p".repeat(32) + "mlndth";
const minerAddress = "bcrt1q" + "z".repeat(32) + "gyzy8e";
const password = randomBytes(32).toString("hex");
const pool = BWG_TEST_EXECUTABLE
  ? await listenSoftware({ minerAddress, serviceAddress, password })
  : await listen({ miner: payoutScript(minerAddress), service: payoutScript(serviceAddress) });
const authority = await port(),
  reference = await port(),
  front = await port();
const accepted = await port(),
  registry = await port(),
  proxy = await port();
const grantSecret = secret();
const restore = process.argv[2] === "--restore";
const recovery = restore || process.argv[2] === "--recovery";
if (recovery) assert(BWG_TEST_EXECUTABLE);
const journey = process.argv[2] === "--journey";
if (journey) assert(BWG_TEST_EXECUTABLE);
const fleet = journey
  ? journeyFleet(origin, grantSecret, url(reference))
  : await localFleet(origin, grantSecret, url(reference), recovery);
const callbackPort = fleet.callbackPort ?? fleet.port;
const credentials = {
  BWG_SERVICE_CLIENT_ID: keys.serviceCredential.clientId,
  BWG_SERVICE_CREDENTIAL: keys.serviceCredential.credential,
  BWG_RELYING_SERVICE_AUDIENCE: origin,
};
const split = {
  BWG_SPLIT_NETWORK: "regtest",
  BWG_SPLIT_BPS: "210",
  BWG_SPLIT_DESTINATION: serviceAddress,
  BWG_POOL_ADAPTER_CHANNEL_TOKEN: secret(),
};
async function run() {
  const renewed = Boolean(BWG_TEST_EXECUTABLE);
  // Freeze the served bundle before launching either tab. Other verification jobs rebuild dist.
  mkdirSync(tmp + "/scripts");
  for (const name of [
    "scripts/serve-gate-origin.ts",
    "scripts/deployment-health.ts",
    "reference",
    "dist/reference-page",
  ]) {
    cpSync(gate + "/" + name, tmp + "/" + name, { recursive: true });
  }
  await Bun.write(tmp + "/page.json", JSON.stringify({ ...page, maybeManagementRenewal: renewed, ...(journey ? { maybeManagementSignup: true } : {}) }));
  role("target/debug/gate-authority", {
    ...credentials,
    ...split,
    BWG_SPLIT_ENDPOINT: endpoint,
    BWG_ENVIRONMENT: "staging",
    BWG_LISTEN_ADDRESS: addr(authority),
    BWG_ALLOWED_ORIGINS: origin,
    BWG_ALLOWED_ACTION_POLICIES: "account-creation.standard.v1" + (renewed ? ",subscription_renewal_v1" : ""),
    BWG_AUTHORITY_ISSUER: origin,
    BWG_AUTHORITY_PUBLIC_BASE_URL: origin,
    BWG_AUTHORITY_JWKS_JSON: jwks,
    BWG_AUTHORITY_SIGNING_KID: keys.signing.kid,
    BWG_AUTHORITY_SIGNING_SEED: keys.signing.seed,
    BWG_OPERATOR_POLICY_URL: origin + "/policies/operator",
    BWG_PRIVACY_URL: origin + "/privacy",
    BWG_TERMS_URL: origin + "/terms",
    BWG_AUTHORITY_DATABASE_URL: database("authority"),
    BWG_WORK_LEASE_AUTHORITY_KID: kid,
    BWG_WORK_LEASE_AUTHORITY_ISSUER: issuer,
    BWG_WORK_LEASE_AUTHORITY_SEED: seed.toString("base64url"),
    BWG_POOL_ADAPTER_GRPC_URL: url(registry),
    BWG_ACCEPTED_WORK_GRPC_LISTEN_ADDRESS: addr(accepted),
  });
  role("target/debug/pool-adapter", {
    ...split,
    BWG_POOL_ADAPTER_DATABASE_URL: database("adapter"),
    BWG_AUTHORITY_GRPC_URL: url(accepted),
    BWG_POOL_ADAPTER_GRPC_LISTEN_ADDRESS: addr(registry),
    BWG_STRATUM_CREDENTIAL_KEY: keys.stratumKey.key,
    BWG_WORKER_STRATUM_ENDPOINT: endpoint,
    BWG_STRATUM_PROXY_LISTEN_ADDRESS: addr(proxy),
    BWG_POOL_UPSTREAM_STRATUM_ADDRESS: addr(pool.port),
    BWG_POOL_UPSTREAM_PASSWORD: password,
  });
  role("target/debug/reference-service", {
    ...credentials,
    BWG_LISTEN_ADDRESS: addr(reference),
    BWG_AUTHORITY_BASE_URL: url(authority),
    BWG_TRUSTED_AUTHORITY_ISSUER: origin,
    BWG_REDEMPTION_URL: origin + "/account-creation/redeem",
    BWG_TRUSTED_AUTHORITY_JWKS_JSON: jwks,
    BWG_RELYING_SERVICE_DATABASE_URL: database("relying"),
    BWG_GRANT_SECRET: grantSecret,
    BWG_GRANT_URL: url(callbackPort) + "/api/internal/grants",
    ...(renewed
      ? {
          BWG_RENEWAL_URL: url(callbackPort) + "/api/internal/renewals",
          BWG_RENEWAL_STARTS: "1",
          BWG_SPLIT_NETWORK: "regtest",
        }
      : {}),
  });
  role(
    "bun",
    {
      BWG_FRONT_GATE: url(authority),
      BWG_FRONT_REFERENCE: url(reference),
      BWG_FRONT_PORT: String(front),
      BWG_FRONT_PAGE_CONFIG_FILE: tmp + "/page.json",
    },
    "--no-env-file",
    "scripts/serve-gate-origin.ts",
  );
  for (let i = 0; i < 80; i++) {
    assert(
      children.every((child) => child.exitCode === null),
      "Gate role stopped",
    );
    await Bun.sleep(200);
    const ok = await fetch(url(front) + "/healthz").then(
      (res) => res.ok,
      () => false,
    );
    if (ok) break;
    assert(i < 79, "Gate startup failed");
  }
  console.log(
    "Disposable Gate and fleet ready",
    interruption ? "(CPU-only interruption)" : renewed ? "(synthetic delivery test)" : "(reject-all control)",
  );
  if (process.argv[2] === "--independence") {
    assert(renewed);
    await independence(restartable.slice(), [authority, accepted, registry, proxy]);
  }
  const maybeRestore = restore ? coordinatedDrill(tmp) : undefined;
  const client = Bun.spawn(["node", "scripts/rehearsal/m3/browser.mjs"], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, M3_TMP: tmp },
    stdout: "pipe",
    stdin: "pipe",
    stderr: "inherit",
  });
  children.push(client);
  client.stdin.write(
    JSON.stringify({
      front,
      proxy,
      management: fleet.port,
      token: fleet.token,
      minerAddress,
      serviceAddress,
      renewed,
      recovery,
      journey,
      interruption,
      checkExport: journey && (await Bun.file(management + "/src/account-data.ts").exists()),
    }) + "\n",
  );
  client.stdin.end();
  const delivered = new Set();
  let interrupted = false;
  for await (const line of createInterface({ input: Readable.fromWeb(client.stdout) })) {
    if (line.startsWith("start ")) {
      const board = line.slice(6);
      fleet.active.add(board);
      if (recovery) await fleet.work(board);
    } else if (line === "interrupt") {
      assert(interruption && !interrupted && fleet.active.size === 1 && fleet.active.has("601"));
      assert.equal(pool.stats.expectedHashes, 429);
      await fleet.beforeInterruption();
      await stopGate(restartable.slice(), [authority, accepted, registry, proxy]);
      interrupted = true;
      console.log("Verified partial work. Authority and adapter listeners closed.");
    } else if (line === "stop") fleet.active.clear();
    else if (line.startsWith("delivery ")) {
      assert(!interruption, "Synthetic completion is forbidden for interruption");
      assert(/^delivery challenge_[a-f0-9]{32}$/.test(line));
      const challenge = line.slice(9);
      assert(!delivered.has(challenge), "Repeated threshold request");
      assert(renewed && pool.stats.expectedHashes === 429 * (delivered.size + 1));
      if (journey) fleet.beforeDelivery(delivered.size);
      delivered.add(challenge);
      if (recovery) await fleet.beforeDelivery(delivered.size);
      if (sandbox) {
        execFileSync("/usr/local/bin/regtest-threshold", [challenge], {
          env: { BWG_POOL_ADAPTER_DATABASE_URL: database("adapter"), BWG_SPLIT_NETWORK: "regtest" },
          stdio: "pipe",
        });
        continue;
      }
      execFileSync(BWG_TEST_EXECUTABLE, ["--ignored", "--exact", "simulated_delivery"], {
        env: {
          PGPASSWORD,
          BWG_TEST_PORT: PGPORT,
          BWG_TEST_ID: PGUSER.slice(3),
          BWG_SPLIT_NETWORK: "regtest",
          BWG_TEST_CHALLENGE: challenge,
        },
        stdio: "pipe",
      });
    } else console.log(line);
  }
  assert.equal(await client.exited, 0);
  if (interruption) {
    assert(interrupted && delivered.size === 0 && fleet.active.size === 0);
    assert.equal(pool.stats.expectedHashes, 429);
    verifyPartialWork();
    await fleet.checkInterruption();
    return;
  }
  assert.equal(delivered.size, journey ? 3 : renewed ? 2 : 0);
  if (renewed) assert.equal(pool.stats.expectedHashes, 429 * delivered.size);
  await fleet.check();
  return maybeRestore;
}
let maybeRestore;
try {
  maybeRestore = await run();
} finally {
  for (const child of children.reverse()) if (child.exitCode === null) child.kill();
  await Promise.all(children.map((child) => child.exited));
  fleet.stop();
  pool.close();
}
maybeRestore?.();
