// Disposable regtest transport fixture. No Bitcoin Core, upstream, payouts or work credit.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { performance } from "node:perf_hooks";

const marker = "/run/bwg-chain";
const script = /^0014[0-9a-f]{40}$/;
const maxSessions = 8;

function output(amount, program) {
  const prefix = Buffer.alloc(9);
  prefix.writeBigUInt64LE(amount);
  prefix[8] = program.length / 2;
  return prefix.toString("hex") + program;
}

/** Check both independent regtest markers and the fixed split before listening. */
export function fixtureConfig(env, chain, mountinfo) {
  const readonly = mountinfo.split("\n").some((line) => {
    const fields = line.split(" ");
    return fields[4] === marker && fields[5]?.split(",").includes("ro");
  });
  const miner = env.MINER_SCRIPT;
  const service = env.SERVICE_SCRIPT;
  if (
    !readonly ||
    chain.trim() !== "regtest" ||
    env.BWG_SPLIT_NETWORK !== "regtest" ||
    !script.test(miner) ||
    !script.test(service) ||
    miner === service
  ) {
    throw new Error("Isolated regtest markers and two distinct test scripts required");
  }
  return { miner, service };
}

function notify({ miner, service }, id) {
  // Null parent and a non-genesis coinbase. The witness and share commitments are placeholders.
  const first = "0200000001" + "00".repeat(32) + "ffffffff1003010001";
  const last =
    "ffffffff05" +
    output(4_895_000_000n, miner) +
    output(105_000_000n, service) +
    output(0n, "6a24aa21a9ed" + "00".repeat(32)) +
    output(0n, "6a00") +
    output(0n, "6a20" + "00".repeat(32)) +
    "00000000";
  return [
    id,
    "00".repeat(32),
    first,
    last,
    [],
    "20000000",
    "17010000",
    Math.floor(Date.now() / 1000)
      .toString(16)
      .padStart(8, "0"),
    true,
  ];
}

function session(socket, terms) {
  const tag = randomBytes(4).toString("hex");
  const deadline = setTimeout(() => socket.destroy(), 60_000);
  let subscribed = false;
  let issued = false;
  let buffered = "";
  let bytes = 0;
  let count = 0;
  const recent = [];
  const send = (frame) => socket.write(JSON.stringify(frame) + "\n");
  function handle({ id, method, params }) {
    if (!Number.isSafeInteger(id) || id < 0 || !Array.isArray(params) || ++count > 64)
      return socket.destroy();
    const reply = (result, error = null) => send({ id, result, error });
    switch (method) {
      case "mining.configure": {
        const mask = params[1]?.["version-rolling.mask"] ?? "1fffe000";
        if (subscribed || !/^[0-9a-fA-F]{8}$/.test(mask)) return socket.destroy();
        return reply({
          "version-rolling": true,
          "version-rolling.mask": (Number.parseInt(mask, 16) & 0x1fffe000)
            .toString(16)
            .padStart(8, "0"),
        });
      }
      case "mining.subscribe":
        if (subscribed) return socket.destroy();
        subscribed = true;
        return reply([
          [
            ["mining.notify", tag],
            ["mining.set_difficulty", tag],
          ],
          tag,
          8,
        ]);
      case "mining.authorize":
        if (
          !subscribed ||
          issued ||
          params.length !== 2 ||
          params.some((v) => typeof v !== "string" || !v.length)
        )
          return socket.destroy();
        issued = true;
        reply(true);
        send({ id: null, method: "mining.set_difficulty", params: [4096] });
        return send({ id: null, method: "mining.notify", params: notify(terms, tag) });
      case "mining.submit": {
        const now = performance.now();
        while (recent.length && now - recent[0] >= 1000) recent.shift();
        if (!issued || recent.length >= 8) return socket.destroy();
        recent.push(now);
        return reply(false, [23, "Synthetic test only. No credit.", null]);
      }
      case "mining.extranonce.subscribe":
      case "mining.suggest_difficulty":
        return reply(false);
      default:
        return socket.destroy();
    }
  }

  socket.on("error", () => socket.destroy());
  socket.once("close", () => clearTimeout(deadline));
  socket.on("data", (chunk) => {
    bytes += chunk.length;
    if (bytes > 32_768) return socket.destroy();
    buffered += chunk.toString("utf8");
    while (!socket.destroyed) {
      const end = buffered.indexOf("\n");
      if (end < 0) {
        if (buffered.length > 2048) socket.destroy();
        return;
      }
      if (end > 2048) return socket.destroy();
      let request;
      try {
        request = JSON.parse(buffered.slice(0, end));
      } catch {
        return socket.destroy();
      }
      if (!request || typeof request !== "object") return socket.destroy();
      buffered = buffered.slice(end + 1);
      handle(request);
    }
  });
}

/** Only the CLI reads deployment state. Tests use synthetic state and an ephemeral port. */
export async function listen(terms, port = 0) {
  const clients = new Set();
  let started = 0;
  const server = createServer((socket) => {
    clients.add(socket);
    socket.once("close", () => clients.delete(socket));
    session(socket, terms);
    if (++started === maxSessions) server.close();
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  function close() {
    if (server.listening) server.close();
    for (const socket of clients) socket.destroy();
  }
  const deadline = setTimeout(close, 600_000);
  server.once("close", () => clearTimeout(deadline));
  return { port: server.address().port, close };
}

if (import.meta.main) {
  const terms = fixtureConfig(
    process.env,
    readFileSync(marker, "utf8"),
    readFileSync("/proc/self/mountinfo", "utf8"),
  );
  await listen(terms, 3340);
}
