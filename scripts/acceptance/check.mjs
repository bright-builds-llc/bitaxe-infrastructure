// Closed Linux guest only. A separate simulated signup supplies the test owner, never ASIC credit.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";

import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { buildSimulators } from "../preflight/build-simulator.mjs";
import { listenSoftware } from "../preflight/pool-earned-software.mjs";
import { ordinaryControl } from "../rehearsal/m3/independence.mjs";
import { hostname } from "../rehearsal/worker.mjs";
import { disposable, hardAction, isolated, publishAction, release, signer } from "./runtime.mjs";
import { readLedger } from "./ledger.mjs";
import { routes } from "./routes.mjs";
import { unusedPort, url } from "./gate.mjs";
import { startTrial } from "../../../bitaxe-worker-management/src/trial";

const tmp = process.env.M3_TMP;
isolated(tmp);
assert.equal(process.env.M4_SANDBOX, "isolated");
const page = await Bun.file(".codex/preflight/page.json").json();
const minerAddress = "bcrt1q" + "z".repeat(32) + "gyzy8e";
const serviceAddress = "bcrt1q" + "p".repeat(32) + "mlndth";
const leaseSeed = randomBytes(32).toString("base64url");
const options = { tmp, page, leaseSeed, minerAddress, serviceAddress, sockets: tmp };
const recipient = "owner@journey.invalid";
const cleanup = [];
await buildSimulators(page, tmp + "/", signer(leaseSeed));

async function edge() {
  const { http, stream } = routes(tmp);
  const pilot = Bun.serve({
    hostname: "127.0.0.1",
    port: 8787,
    fetch(req, server) {
      const headers = req.headers;
      if (
        headers.has("cookie") ||
        headers.has("authorization") ||
        new URL(req.url).pathname !== "/api/relay" ||
        !server.upgrade(req)
      ) {
        return new Response(null, { status: 403 });
      }
    },
    websocket: {
      message(ws, msg) {
        if (msg === "probe") ws.send("paired pilot only");
      },
    },
  });
  cleanup.push(() => pilot.stop(true));
  const config = `load_module /usr/lib/nginx/modules/ngx_stream_module.so;
    pid ${tmp}/nginx.pid; error_log stderr warn; daemon off;
    events {}
    http {
      client_body_temp_path ${tmp}/body; proxy_temp_path ${tmp}/proxy;
      fastcgi_temp_path ${tmp}/fast; uwsgi_temp_path ${tmp}/uwsgi; scgi_temp_path ${tmp}/scgi;
      access_log off;
      server { listen 127.0.0.1:14443 ssl; server_name ${hostname};
        ssl_certificate ${tmp}/cert; ssl_certificate_key ${tmp}/key;
        client_max_body_size 128k; ${http}
      }
    }
    stream { server { listen 127.0.0.1:13334 ssl;
      ssl_certificate ${tmp}/cert; ssl_certificate_key ${tmp}/key; ${stream}
    } }`;
  writeFileSync(tmp + "/nginx.conf", config);
  const child = Bun.spawn(["nginx", "-p", tmp, "-e", "stderr", "-c", tmp + "/nginx.conf"], {
    stdout: "ignore",
    stderr: Bun.file(tmp + "/nginx.log"),
  });
  cleanup.push(async () => {
    if (child.exitCode === null) child.kill();
    await child.exited;
  });
  await Bun.sleep(300);
  assert(child.exitCode === null, "Guest nginx startup failed");
}

async function checkRoutes() {
  // Use the real TLS edge from outside the trial processes, with a throwaway pilot stand-in.
  const args = [
    "curl",
    "-sS",
    "--max-time",
    "3",
    "--cacert",
    tmp + "/cert",
    "--connect-to",
    hostname + ":443:127.0.0.1:14443",
    "--http1.1",
    "-o",
    "/dev/null",
    "-w",
    "%{http_code}",
  ];
  for (const [path, expected] of [
    ["/api/health", "200"],
    ["/api/internal/grants", "404"],
    ["/api/internal/renewals", "404"],
    ["/api/pair", "404"],
    ["/api/relay", "404"],
  ]) {
    const proc = Bun.spawn([...args, "https://" + hostname + path], { stdout: "pipe", stderr: "ignore" });
    const status = await new Response(proc.stdout).text();
    assert.equal(await proc.exited, 0);
    assert.equal(status, expected, "unexpected edge response on " + path + ": " + status);
  }
  await new Promise((resolve, reject) => {
    const socket = new WebSocket("wss://127.0.0.1:14443/api/relay", {
      tls: { ca: readFileSync(tmp + "/cert") },
      headers: { Cookie: "__Host-fleet=sentinel", Authorization: "Bearer sentinel" },
    });
    const timeout = setTimeout(() => {
      socket.close();
      reject(new Error("WSS probe timed out"));
    }, 4000);
    socket.onopen = () => socket.send("probe");
    socket.onerror = () => reject(new Error("WSS relay unavailable"));
    socket.onmessage = ({ data }) => {
      clearTimeout(timeout);
      socket.close();
      if (data === "paired pilot only") resolve();
      else reject(new Error("Relay delivered to wrong receiver"));
    };
  });
}

async function chrome(mode, receive) {
  const proc = Bun.spawn(["node", "scripts/acceptance/inspect.mjs", mode, minerAddress, serviceAddress], {
    stdout: "pipe",
    stderr: "inherit",
    env: { PATH: process.env.PATH, HOME: process.env.HOME, M3_TMP: tmp },
  });
  try {
    for await (const line of createInterface({ input: Readable.fromWeb(proc.stdout) })) {
      if (line.startsWith("delivery ") || line === "backup verified") await receive(line);
      else console.log(line);
    }
    assert.equal(await proc.exited, 0);
  } finally {
    if (proc.exitCode === null) proc.kill();
    await proc.exited;
  }
}

function noCredit(active, trial) {
  assert.equal(active.verifier.stats.difficulty, 512);
  assert.equal(active.verifier.stats.sessions, 1);
  assert.equal(active.verifier.stats.expectedHashes, 0);
  assert.equal(
    active.query("authority", "SELECT count(*) FROM gate_authority.gate_pass_issuance_intents"),
    "0",
  );
  assert.equal(active.query("adapter", "SELECT count(*) FROM pool_adapter.accepted_work_outbox"), "0");
  assert.equal(trial.store.db.query("SELECT count(*) n FROM renewal_receipts").get().n, 0);
  assert.deepEqual(readLedger(trial.phase(), active.query, trial.store), {
    work: "",
    delivered: "",
    issued: "",
    outcome: "",
    records: [],
  });
  assert.throws(() => active.confirm());
}

async function signup(pool) {
  const settings = await disposable(tmp, recipient);
  const { trial } = settings;
  cleanup.push(trial.close);
  const active = await hardAction({ ...options, ...settings });
  cleanup.push(active.close);
  await checkRoutes();
  console.log("Edge isolation passed");
  await pool.first();
  await chrome("signup", () => assert.fail("No simulation permitted for hard work"));
  noCredit(active, trial);
  for (const table of ["accounts", "outbox", "grants"]) {
    assert.equal(trial.store.db.query("SELECT count(*) n FROM " + table).get().n, 0);
  }
  assert.throws(() => trial.enableRenewal());
  await active.close();
  trial.close();
  console.log("Canceled signup left no grant, recipient, account or mail.");
}

async function renewal() {
  const reference = await unusedPort();
  const trial = startTrial({ directory: tmp + "/fixture-account", recipient, renewalOrigin: url(reference) });
  cleanup.push(trial.close);
  const base = tmp + "/fixture";
  mkdirSync(base);
  const password = randomBytes(32).toString("hex");
  const verifier = await listenSoftware({ minerAddress, serviceAddress, password });
  const fixture = [() => verifier.close()];
  cleanup.push(() => release(fixture));
  const { PGUSER, PGPASSWORD } = process.env;
  const db = Object.fromEntries(
    ["authority", "relying", "adapter"].map((role) => [
      role,
      "postgres://" + PGUSER + ":" + PGPASSWORD + "@127.0.0.1:5432/regtest_" + role,
    ]),
  );
  await publishAction({
    ...options,
    tmp: base,
    trial,
    reference,
    action: "signup",
    verifier,
    password,
    db,
    cleanup: fixture,
  });
  let active;
  let expires;
  await chrome("fixture", async (line) => {
    if (line === "backup verified") {
      assert(!active);
      trial.enableRenewal();
      expires = trial.store.db.query("SELECT expires FROM subscriptions").get().expires;
      await release(fixture);
      active = await hardAction({ ...options, trial, reference });
      cleanup.push(active.close);
      await checkRoutes();
      writeFileSync(tmp + "/next", "ready", { flag: "wx" });
      return;
    }
    assert(!active && /^delivery challenge_[a-f0-9]{32}$/.test(line));
    assert.equal(verifier.stats.expectedHashes, 429);
    execFileSync("/usr/local/bin/regtest-threshold", [line.slice(9)], {
      env: { BWG_POOL_ADAPTER_DATABASE_URL: db.adapter, BWG_SPLIT_NETWORK: "regtest" },
      stdio: "pipe",
    });
    for (let i = 0; i < 200; i++) {
      if (trial.store.db.query("SELECT count(*) n FROM outbox").get().n) break;
      await Bun.sleep(100);
    }
    writeFileSync(tmp + "/code", trial.verificationCode(), { flag: "wx", mode: 0o600 });
  });
  unlinkSync(tmp + "/code");
  noCredit(active, trial);
  assert.equal(trial.store.db.query("SELECT expires FROM subscriptions").get().expires, expires);
  assert.equal(trial.store.db.query("SELECT count(*) n FROM devices").get().n, 0);
  trial.stopStarts();
  await checkRoutes();
  console.log("Separate synthetic signup, backup sign-in, hard renewal cancellation and drain passed.");
}

try {
  await edge();
  const pool = ordinaryControl();
  cleanup.push(pool.close);
  await pool.ready();
  await signup(pool);
  await pool.second("across the dedicated hardware-difficulty preview");
  await renewal();
} finally {
  await release(cleanup);
}
