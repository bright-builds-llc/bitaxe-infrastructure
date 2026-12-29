// Private loopback backend. Gate remains responsible for the lease, challenge and durable credit.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:net";
import { performance } from "node:perf_hooks";
import { checkShare, issueJob } from "./pool-earned-work.mjs";

const maxSessions = 8;
const versionMask = 0x1fffe000;

function authorized(terms, params) {
  if (params.length !== 2 || params[0] !== terms.minerAddress) return false;
  const secret = params[1];
  if (typeof secret !== "string" || !/^[0-9a-f]{64}$/.test(secret)) return false;
  return timingSafeEqual(Buffer.from(secret), Buffer.from(terms.password));
}

function connection(socket, terms, token, run) {
  const tag = token.slice(8, 16);
  let configured = false;
  let subscribed = false;
  let mask = 0;
  let maybeJob;
  let requests = 0;
  let bytes = 0;
  let pending = "";
  let sealed = false;
  const recent = [];
  const send = (data) => socket.write(JSON.stringify(data) + "\n");
  const drop = () => socket.destroy();

  function submit(params, reply) {
    const now = performance.now();
    while (recent.length && now - recent[0] >= 1000) recent.shift();
    if (!maybeJob || recent.length >= 8) return drop();
    recent.push(now);
    const result = checkShare(maybeJob, params);
    const code = result.error ?? (run.seen.has(result.hash) ? 22 : 0);
    if (code) {
      run.stats.rejected++;
      run.report();
      return reply(false, [code, "Isolated share rejected", null]);
    }
    run.seen.add(result.hash);
    run.stats.accepted++;
    run.stats.expectedHashes += Number(result.work);
    sealed = run.stats.expectedHashes >= run.limits.budget;
    reply(true);
    if (sealed) run.complete(socket);
    run.report();
  }

  function handle({ id, method, params }) {
    if (!Number.isSafeInteger(id) || id < 0 || !Array.isArray(params) || ++requests > 512) {
      return drop();
    }
    const reply = (result, error = null) => send({ id, result, error });
    switch (method) {
      case "mining.configure": {
        const requested = params[1]?.["version-rolling.mask"] ?? "1fffe000";
        if (configured || subscribed || !Array.isArray(params[0]) ||
            !params[0].includes("version-rolling") || typeof requested !== "string" ||
            !/^[0-9a-f]{8}$/i.test(requested)) return drop();
        mask = Number.parseInt(requested, 16) & versionMask;
        configured = true;
        return reply({
          "version-rolling": true,
          "version-rolling.mask": mask.toString(16).padStart(8, "0"),
        });
      }
      case "mining.subscribe":
        if (subscribed) return drop();
        subscribed = true;
        return reply([[["mining.notify", tag], ["mining.set_difficulty", tag]], tag, 8]);
      case "mining.authorize":
        if (!subscribed || maybeJob || !authorized(terms, params)) {
          reply(false, [24, "Unauthorized", null]);
          return socket.end();
        }
        maybeJob = issueJob(terms, token, Math.floor(Date.now() / 1000), run.limits, mask);
        reply(true);
        send({ id: null, method: "mining.set_difficulty", params: [maybeJob.difficulty] });
        return send({ id: null, method: "mining.notify", params: maybeJob.params });
      case "mining.submit":
        return submit(params, reply);
      case "mining.extranonce.subscribe":
      case "mining.suggest_difficulty":
        return reply(false);
      default:
        return drop();
    }
  }

  socket.setTimeout(60_000, drop);
  socket.on("error", drop);
  socket.on("data", (chunk) => {
    if (sealed) return;
    bytes += chunk.length;
    if (bytes > 128 * 1024) return drop();
    pending += chunk.toString("utf8");
    while (!sealed && !socket.destroyed && !socket.writableEnded) {
      if (performance.now() >= run.deadline) return run.close();
      const end = pending.indexOf("\n");
      if (end < 0) {
        if (pending.length > 2048) drop();
        return;
      }
      if (end > 2048) return drop();
      let frame;
      try {
        frame = JSON.parse(pending.slice(0, end));
      } catch {
        return drop();
      }
      if (!frame || typeof frame !== "object") return drop();
      pending = pending.slice(end + 1);
      handle(frame);
    }
  });
}

/** A single bounded run. Reconnects get fresh jobs and share the original budget and deadline. */
export async function startVerifier(terms, limits, maybeReport) {
  const stats = { sessions: 0, difficulty: limits.difficulty, accepted: 0, rejected: 0, expectedHashes: 0 };
  const sessionLimit = limits.singleSession ? 1 : maxSessions;
  if (limits.singleSession) {
    const { action, policy, budget } = limits;
    Object.assign(stats, { action, policy, budget, terminal: "running" });
  }
  const clients = new Set();
  const run = {
    limits, stats, seen: new Set(), deadline: performance.now() + limits.lifetime,
    close: expire, complete, report: () => maybeReport?.({ ...stats }),
  };
  let finished = false;
  const server = createServer((socket) => {
    if (finished || stats.sessions >= sessionLimit || clients.size) return socket.destroy();
    stats.sessions++;
    run.report();
    clients.add(socket);
    socket.once("close", () => clients.delete(socket));
    connection(socket, terms, randomBytes(32).toString("hex"), run);
    if (stats.sessions === sessionLimit) server.close();
  });
  function complete(socket) {
    finished = true;
    if (limits.singleSession) {
      stats.terminal = "complete";
      // Sealing prevents further work. The last reply still needs its delivery window.
      clearTimeout(timer);
    }
    if (server.listening) server.close();
    // EOF tells the adapter to end the lease. Allow the independent delivery
    // worker to acknowledge the last share before the miner disconnects.
    const drain = setTimeout(() => socket.destroy(), 10_000);
    socket.once("close", () => clearTimeout(drain));
  }
  function expire() {
    if (limits.singleSession && !finished) stats.terminal = "timeout";
    close();
  }
  function close() {
    if (stats.terminal === "running") stats.terminal = "stopped";
    finished = true;
    if (server.listening) server.close();
    for (const socket of clients) socket.destroy();
  }
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(limits.port, "127.0.0.1", resolve);
  });
  run.report();
  const timer = setTimeout(expire, limits.lifetime);
  const done = new Promise((resolve) => server.once("close", () => {
    clearTimeout(timer);
    if (stats.terminal === "running") stats.terminal = "stopped";
    if (limits.singleSession) run.report();
    resolve({ ...stats });
  }));
  return { port: server.address().port, close, done, get stats() { return { ...stats }; } };
}
