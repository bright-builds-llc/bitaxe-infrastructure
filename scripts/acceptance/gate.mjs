// Fresh Gate processes per action. No pilot environment, wallets or reusable database names.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { generateGateDeploymentKeys } from "../../../bitaxe-turnstile-system/scripts/gate-deployment-keys";
import { hostname, endpoint } from "../rehearsal/worker.mjs";
import { m4Action, m4Page } from "../preflight/m4.mjs";

const origin = "https://" + hostname;
const address = (port) => "127.0.0.1:" + port;
export const url = (port) => "http://" + address(port);
const gate = "../bitaxe-turnstile-system";
const secret = () => randomBytes(32).toString("base64url");

export async function unusedPort() {
  const probe = createServer();
  await new Promise((resolve, reject) => probe.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** Refuse any cluster other than the one initialized inside this private runtime. */
export function privateCluster(tmp) {
  const { PGHOST, PGPORT, PGUSER, PGPASSWORD } = process.env;
  assert(PGHOST === "127.0.0.1" && PGPORT === "5432" && /^m3_[a-f0-9]{32}$/.test(PGUSER));
  assert(/^[a-f0-9]{64}$/.test(PGPASSWORD));
  const env = { PATH: process.env.PATH, PGHOST, PGPORT, PGUSER, PGPASSWORD };
  const sql = (db, query) =>
    execFileSync("psql", ["-XAtq", "-v", "ON_ERROR_STOP=1", "-d", db, "-c", query], {
      env,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  assert.equal(sql("postgres", "SHOW data_directory"), tmp + "/db");
  return (action) => {
    m4Action(action);
    const prefix = "trial_" + action + "_";
    const db = {};
    for (const name of ["authority", "relying", "adapter"]) {
      execFileSync("createdb", [prefix + name], { env, stdio: "pipe" });
      db[name] = "postgres://" + PGUSER + ":" + PGPASSWORD + "@127.0.0.1:5432/" + prefix + name;
    }
    return { db, query: (name, stmt) => sql(prefix + name, stmt) };
  };
}

/** Bind the operator-selected policy at the Authority as well as at the browser. */
export async function startGate({
  action,
  trial,
  reference,
  verifier,
  password,
  leaseSeed,
  page,
  serviceAddress,
  db,
  tmp,
  cleanup,
}) {
  const directory = tmp + "/" + action;
  mkdirSync(directory, { mode: 0o700 });
  const keys = await generateGateDeploymentKeys();
  const raw = structuredClone(page);
  assert.deepEqual(raw.authorityTrust.trustedKeys, []);
  raw.authorityTrust.trustedKeys = keys.publicKeys;
  const config = m4Page(raw, action);
  await Bun.write(directory + "/page.json", JSON.stringify(config));
  const children = [];
  const ports = new Set([trial.server.port, reference, verifier.port]);
  async function next() {
    const port = await unusedPort();
    if (ports.has(port)) return next();
    ports.add(port);
    return port;
  }
  const authority = await next(),
    front = await next(),
    proxy = await next();
  const accepted = await next(),
    registry = await next();
  const role = (binary, vars, ...args) => {
    const proc = Bun.spawn([binary, ...args], {
      cwd: gate,
      env: { PATH: process.env.PATH, ...vars },
      stdout: "ignore",
      stderr: Bun.file(directory + "/" + binary.split("/").pop() + ".log"),
    });
    children.push(proc);
  };
  cleanup.push(async () => {
    for (const proc of children.reverse()) if (proc.exitCode === null) proc.kill();
    await Promise.all(children.map((proc) => proc.exited));
  });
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
  const jwks = JSON.stringify(keys.publicKeys);
  role("target/debug/gate-authority", {
    ...credentials,
    ...split,
    BWG_SPLIT_ENDPOINT: endpoint,
    BWG_ENVIRONMENT: "staging",
    BWG_LISTEN_ADDRESS: address(authority),
    BWG_ALLOWED_ORIGINS: origin,
    BWG_ALLOWED_ACTION_POLICIES: m4Action(action).policy,
    BWG_AUTHORITY_ISSUER: origin,
    BWG_AUTHORITY_PUBLIC_BASE_URL: origin,
    BWG_AUTHORITY_JWKS_JSON: jwks,
    BWG_AUTHORITY_SIGNING_KID: keys.signing.kid,
    BWG_AUTHORITY_SIGNING_SEED: keys.signing.seed,
    BWG_OPERATOR_POLICY_URL: origin + "/policies/operator",
    BWG_PRIVACY_URL: origin + "/privacy",
    BWG_TERMS_URL: origin + "/terms",
    BWG_AUTHORITY_DATABASE_URL: db.authority,
    BWG_WORK_LEASE_AUTHORITY_KID: "isolated-regtest-only",
    BWG_WORK_LEASE_AUTHORITY_ISSUER: "isolated-regtest",
    BWG_WORK_LEASE_AUTHORITY_SEED: leaseSeed,
    BWG_POOL_ADAPTER_GRPC_URL: url(registry),
    BWG_ACCEPTED_WORK_GRPC_LISTEN_ADDRESS: address(accepted),
  });
  role("target/debug/pool-adapter", {
    ...split,
    BWG_POOL_ADAPTER_DATABASE_URL: db.adapter,
    BWG_AUTHORITY_GRPC_URL: url(accepted),
    BWG_POOL_ADAPTER_GRPC_LISTEN_ADDRESS: address(registry),
    BWG_STRATUM_CREDENTIAL_KEY: keys.stratumKey.key,
    BWG_WORKER_STRATUM_ENDPOINT: endpoint,
    BWG_STRATUM_PROXY_LISTEN_ADDRESS: address(proxy),
    BWG_POOL_UPSTREAM_STRATUM_ADDRESS: address(verifier.port),
    BWG_POOL_UPSTREAM_PASSWORD: password,
  });
  const callback = url(trial.server.port) + "/api/internal/";
  role("target/debug/reference-service", {
    ...credentials,
    BWG_LISTEN_ADDRESS: address(reference),
    BWG_AUTHORITY_BASE_URL: url(authority),
    BWG_TRUSTED_AUTHORITY_ISSUER: origin,
    BWG_REDEMPTION_URL: origin + "/account-creation/redeem",
    BWG_TRUSTED_AUTHORITY_JWKS_JSON: jwks,
    BWG_RELYING_SERVICE_DATABASE_URL: db.relying,
    BWG_GRANT_SECRET: action === "signup" ? trial.signupSecret : trial.renewalSecret,
    BWG_GRANT_URL: callback + "grants",
    ...(action === "renewal"
      ? { BWG_RENEWAL_URL: callback + "renewals", BWG_RENEWAL_STARTS: "1", BWG_SPLIT_NETWORK: "regtest" }
      : {}),
  });
  role(
    "bun",
    {
      BWG_FRONT_GATE: url(authority),
      BWG_FRONT_REFERENCE: url(reference),
      BWG_FRONT_PORT: String(front),
      BWG_FRONT_PAGE_CONFIG_FILE: directory + "/page.json",
    },
    "--no-env-file",
    "scripts/serve-gate-origin.ts",
  );
  for (let attempt = 0; attempt < 80; attempt++) {
    await Bun.sleep(200);
    assert(
      children.every((proc) => proc.exitCode === null),
      "Trial Gate role stopped during startup",
    );
    const ok = await fetch(url(front) + "/healthz", { signal: AbortSignal.timeout(1000) }).then(
      (r) => r.ok,
      () => false,
    );
    if (ok) return { front, proxy, config, children };
  }
  throw new Error("Isolated Gate never became ready");
}
