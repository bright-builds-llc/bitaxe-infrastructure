import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { connect as raw } from "node:net";
import { connect } from "node:tls";
import { createInterface } from "node:readline";
import { checkPayout, share } from "../rehearsal/worker.mjs";
import { startPool } from "./pool.mjs";

const request = (id, method, params) => JSON.stringify({ id, method, params }) + "\n";
const subscribe = request(2, "mining.subscribe", ["isolated-test"]);
const authorize = request(3, "mining.authorize", ["transport-test", "x"]);
const submit = request(4, "mining.submit", [
  "transport-test",
  "deadbeef",
  "00".repeat(8),
  "66000000",
  "00000000",
]);

async function fixture(t, options) {
  const server = await startPool({ lifetimeMs: 3000, ...options });
  t.after(() => {
    server.close();
    return server.done;
  });
  return server;
}

async function dial(t, server, tls = {}) {
  const socket = connect({
    host: server.host,
    port: server.port,
    ca: server.cert,
    servername: "localhost",
    rejectUnauthorized: true,
    ...tls,
  });
  t.after(() => socket.destroy());
  await once(socket, "secureConnect");
  assert.equal(socket.authorized, true);
  const reader = createInterface({ input: socket })[Symbol.asyncIterator]();
  return {
    socket,
    reply: async () => JSON.parse((await reader.next()).value),
  };
}

test("trusted TLS returns one synthetic job, no live payout, no Gate credit", async (t) => {
  // Arrange
  const server = await fixture(t);
  const { socket, reply } = await dial(t, server);

  // Act
  socket.write(request(1, "mining.configure", [["version-rolling"], {}]) + subscribe.slice(0, 8));
  socket.write(subscribe.slice(8) + authorize);
  const configured = await reply();
  const sub = await reply();
  const auth = await reply();
  const difficulty = await reply();
  const work = await reply();
  socket.write(submit);
  const refusal = await reply();
  socket.end();

  // Assert
  assert.equal(configured.result["version-rolling.mask"], "1fffe000");
  assert.equal(auth.result, true);
  assert.deepEqual(difficulty.params, [4096]);
  assert.equal(work.method, "mining.notify");
  const job = work.params;
  assert.equal(job[1], "00".repeat(32));
  assert.equal(job[6], "17010000");
  const coinbase = Buffer.from(job[2] + sub.result[1] + "00".repeat(sub.result[2]) + job[3], "hex");
  const output = 42 + coinbase[41] + 4;
  assert.equal(coinbase[output], 1);
  assert.equal(coinbase.readBigUInt64LE(output + 1), 0n);
  assert.equal(coinbase[output + 10], 0x6a);
  assert.match(coinbase.toString("ascii"), /NOCREDIT/);
  assert.throws(() => checkPayout(coinbase, "unused", "unused"), /unexpected output count/);
  assert.throws(() => share(job, coinbase, 4096), /scaled regtest/);
  assert.equal(refusal.result, false);
  assert.equal(refusal.error[0], 23);
  assert.deepEqual(await server.done, {
    jobs: 1,
    requests: 4,
    refused: 1,
    accepted: 0,
    reason: "peer-closed",
  });
});

test("rejects an untrusted certificate before any job", async (t) => {
  const server = await fixture(t);
  await assert.rejects(dial(t, server, { ca: [] }), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" });
  assert.equal((await server.done).jobs, 0);
});

test("rejects a wrong hostname even when the leaf is trusted", async (t) => {
  const server = await fixture(t);
  await assert.rejects(dial(t, server, { servername: "wrong.invalid" }), {
    code: "ERR_TLS_CERT_ALTNAME_INVALID",
  });
  assert.equal((await server.done).jobs, 0);
});

test("rejects a trusted but expired certificate", async (t) => {
  const server = await fixture(t, { expired: true });
  await assert.rejects(dial(t, server), { code: "CERT_HAS_EXPIRED" });
  assert.equal((await server.done).jobs, 0);
});

test("interrupts a session after job delivery and closes the listener", async (t) => {
  // Arrange
  const server = await fixture(t, { interruptMs: 150 });
  const { socket } = await dial(t, server);
  const closed = once(socket, "close");

  // Act
  socket.write(subscribe + authorize);
  const outcome = await server.done;
  await closed;

  // Assert
  assert.equal(outcome.jobs, 1);
  assert.equal(outcome.reason, "interrupted");
  await assert.rejects(dial(t, server), { code: "ECONNREFUSED" });
});

test("rejects ordinary credentials and sends no job", async (t) => {
  const server = await fixture(t);
  const { socket } = await dial(t, server);
  socket.write(subscribe + request(3, "mining.authorize", ["wrong", "wrong"]));
  const outcome = await server.done;
  assert.equal(outcome.jobs, 0);
  assert.equal(outcome.reason, "unauthorized");
});

test("terminates bursts after eight refused shares", async (t) => {
  const server = await fixture(t);
  const { socket } = await dial(t, server);
  socket.write(subscribe + authorize + submit.repeat(9));
  const outcome = await server.done;
  assert.equal(outcome.refused, 8);
  assert.equal(outcome.reason, "rate-limit");
  assert.equal(outcome.accepted, 0);
});

test("a stalled peer cannot extend the absolute deadline", async (t) => {
  const server = await fixture(t, { lifetimeMs: 150 });
  const socket = raw(server.port, server.host);
  t.after(() => socket.destroy());
  await once(socket, "connect");
  assert.equal((await server.done).reason, "deadline");
});

test("the lifetime cannot exceed thirty seconds", async () => {
  await assert.rejects(startPool({ lifetimeMs: 30_001 }), /Invalid fixture bounds/);
});

test("a second client cannot receive a job during an open session", async (t) => {
  const server = await fixture(t);
  const first = await dial(t, server);
  await assert.rejects(dial(t, server), { code: "ECONNRESET" });
  first.socket.write(subscribe + authorize);
  assert.equal((await first.reply()).id, 2);
  assert.equal((await first.reply()).result, true);
  first.socket.end();
  assert.equal((await server.done).jobs, 1);
});

test("a duplicate authorization cannot release another job", async (t) => {
  const server = await fixture(t);
  const { socket } = await dial(t, server);
  socket.write(subscribe + authorize + authorize);
  const outcome = await server.done;
  assert.equal(outcome.jobs, 1);
  assert.equal(outcome.reason, "unauthorized");
});

test("an oversized line closes the connection without echoing it", async (t) => {
  const server = await fixture(t);
  const { socket } = await dial(t, server);
  socket.write("Z".repeat(1025));
  const outcome = await server.done;
  assert.equal(outcome.reason, "line-limit");
  assert.doesNotMatch(JSON.stringify(outcome), /ZZZ/);
});

test("a client cannot keep sending work requests indefinitely", async (t) => {
  const server = await fixture(t);
  const { socket } = await dial(t, server);
  socket.write(request(7, "mining.suggest_difficulty", [1e-10]).repeat(49));
  const outcome = await server.done;
  assert.equal(outcome.reason, "request-limit");
  assert.equal(outcome.jobs, 0);
});

test("plaintext never receives a Stratum response", async (t) => {
  const server = await fixture(t);
  const socket = raw(server.port, server.host);
  t.after(() => socket.destroy());
  await once(socket, "connect");
  socket.write(subscribe);
  const outcome = await server.done;
  assert.equal(outcome.jobs, 0);
  assert.equal(outcome.requests, 0);
});
