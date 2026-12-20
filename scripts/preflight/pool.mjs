// One-shot TLS Stratum transport check. No chain, share accounting or upstream connection.
import { spawnSync } from "node:child_process";
import { createServer } from "node:tls";
import { performance } from "node:perf_hooks";
import { generateKeyPairSync } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

const maxLifetimeMs = 30_000;
const maxInput = 16_384;
const maxLine = 1_024;
const maxRequests = 48;
const maxSubmits = 32;
const maxSubmitsPerSecond = 8;
const difficulty = 4096;
const address = "127.0.0.1";
const jobId = "deadbeef";
const user = "transport-test";

function issueCertificate(expired) {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const key = privateKey.export({ type: "pkcs8", format: "pem" });
  const helper = fileURLToPath(new URL("./pool-certificate", import.meta.url));
  const child = spawnSync("bash", [helper, expired ? "expired" : "valid"], {
    input: key,
    encoding: "utf8",
    timeout: 5000,
  });
  if (child.status !== 0 || !child.stdout?.includes("BEGIN CERTIFICATE")) {
    throw new Error("Ephemeral TLS fixture setup failed. Check OpenSSL support.");
  }
  return { key, cert: child.stdout };
}

function syntheticJob() {
  // A null parent and a non-genesis coinbase with only an unspendable zero output.
  const prefix = "0200000001" + "00".repeat(32) + "ffffffff1003010001";
  const suffix = "ffffffff01" + "00".repeat(8) + "0a6a084e4f43524544495400000000";
  const time = Math.floor(Date.now() / 1000)
    .toString(16)
    .padStart(8, "0");
  return [jobId, "00".repeat(32), prefix, suffix, [], "20000000", "17010000", time, true];
}

function serve(socket, stats, finish, interruptMs) {
  let subscribed = false;
  let pending = "";
  let bytes = 0;
  let interrupt;
  const recent = [];
  const send = (message) => socket.write(JSON.stringify(message) + "\n");
  socket.once("close", () => clearTimeout(interrupt));
  socket.on("error", () => finish("socket-error"));
  socket.once("end", () => finish("peer-closed"));

  function handle({ id, method, params }) {
    if (!Number.isSafeInteger(id) || id < 0 || !Array.isArray(params)) return finish("invalid");
    if (++stats.requests > maxRequests) return finish("request-limit");
    const reply = (result, error = null) => send({ id, result, error });
    switch (method) {
      case "mining.configure": {
        const mask = params[1]?.["version-rolling.mask"] ?? "1fffe000";
        if (subscribed || !/^[0-9a-fA-F]{8}$/.test(mask)) return finish("invalid");
        return reply({
          "version-rolling": true,
          "version-rolling.mask": (Number.parseInt(mask, 16) & 0x1fffe000)
            .toString(16)
            .padStart(8, "0"),
        });
      }
      case "mining.subscribe":
        if (subscribed) return finish("invalid");
        subscribed = true;
        return reply([
          [
            ["mining.notify", "test"],
            ["mining.set_difficulty", "test"],
          ],
          "00000001",
          8,
        ]);
      case "mining.authorize":
        if (
          !subscribed ||
          stats.jobs ||
          params.length !== 2 ||
          params[0] !== user ||
          params[1] !== "x"
        ) {
          return finish("unauthorized");
        }
        reply(true);
        send({ id: null, method: "mining.set_difficulty", params: [difficulty] });
        send({ id: null, method: "mining.notify", params: syntheticJob() });
        stats.jobs++;
        if (interruptMs) interrupt = setTimeout(() => finish("interrupted"), interruptMs);
        return;
      case "mining.extranonce.subscribe":
      case "mining.suggest_difficulty":
        return reply(false);
      case "mining.submit": {
        if (!stats.jobs || params[0] !== user || params[1] !== jobId) return finish("invalid");
        const now = performance.now();
        while (recent.length && now - recent[0] >= 1000) recent.shift();
        if (recent.length >= maxSubmitsPerSecond) return finish("rate-limit");
        if (stats.refused >= maxSubmits) return finish("submit-limit");
        recent.push(now);
        stats.refused++;
        return reply(false, [23, "Transport test only. No credit.", null]);
      }
      default:
        return finish("invalid");
    }
  }

  socket.setEncoding("utf8");
  socket.on("data", (chunk) => {
    bytes += Buffer.byteLength(chunk);
    if (bytes > maxInput) return finish("input-limit");
    pending += chunk;
    while (!socket.destroyed) {
      const end = pending.indexOf("\n");
      if (end < 0) {
        if (pending.length > maxLine) finish("line-limit");
        return;
      }
      if (end > maxLine) return finish("line-limit");
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      let request;
      try {
        request = JSON.parse(line);
      } catch {
        return finish("invalid");
      }
      if (!request || typeof request !== "object") return finish("invalid");
      handle(request);
    }
  });
}

/** Run one local test session. Optional durations may shorten the fixed bounds. */
export async function startPool({
  lifetimeMs = maxLifetimeMs,
  interruptMs = 0,
  expired = false,
} = {}) {
  if (
    !Number.isInteger(lifetimeMs) ||
    lifetimeMs < 1 ||
    lifetimeMs > maxLifetimeMs ||
    !Number.isInteger(interruptMs) ||
    interruptMs < 0 ||
    interruptMs >= lifetimeMs
  ) {
    throw new Error("Invalid fixture bounds");
  }
  const material = issueCertificate(expired);
  const server = createServer({ ...material, minVersion: "TLSv1.2", handshakeTimeout: 5000 });
  const stats = { jobs: 0, requests: 0, refused: 0, accepted: 0 };
  const { promise: done, resolve } = Promise.withResolvers();
  let terminal = false;
  let client;
  let secured;
  let deadline;
  function finish(reason) {
    if (terminal) return;
    terminal = true;
    clearTimeout(deadline);
    secured?.destroy();
    client?.destroy();
    server.close(() => resolve({ ...stats, reason }));
  }
  server.maxConnections = 1;
  server.once("connection", (socket) => {
    client = socket;
    socket.once("close", () => finish("closed"));
  });
  server.on("connection", (socket) => {
    if (client !== socket) socket.destroy();
  });
  server.on("tlsClientError", () => finish("tls-error"));
  server.on("secureConnection", (socket) => {
    if (terminal || stats.jobs) return socket.destroy();
    secured = socket;
    serve(socket, stats, finish, interruptMs);
  });
  await new Promise((ready, reject) => {
    server.once("error", reject);
    server.listen(0, address, ready);
  });
  server.on("error", () => finish("listener-error"));
  deadline = setTimeout(() => finish("deadline"), lifetimeMs);
  return {
    host: address,
    port: server.address().port,
    cert: material.cert,
    done,
    close: () => finish("stopped"),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length > 3 || (process.argv[2] && process.argv[2] !== "--interrupt")) {
    throw new Error("Usage: node scripts/preflight/pool.mjs [--interrupt]");
  }
  const fixture = await startPool({ interruptMs: process.argv[2] ? 5000 : 0 });
  console.log(
    JSON.stringify({
      mode: "transport-only",
      host: fixture.host,
      port: fixture.port,
      cert: fixture.cert,
    }),
  );
  const summary = await fixture.done;
  console.log(JSON.stringify(summary));
  if (
    !summary.jobs ||
    !["deadline", "interrupted", "peer-closed", "closed"].includes(summary.reason)
  ) {
    process.exitCode = 1;
  }
}
