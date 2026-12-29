import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { connect } from "node:net";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { checkPayout, payoutScript } from "../rehearsal/worker.mjs";
import { listenM4, m4Action, verifyM4Report } from "./m4.mjs";
import { startVerifier } from "./pool-earned-server.mjs";
import { earnedConfig } from "./pool-earned.mjs";
import { checkShare, issueJob, sessionTerms, stagedLimits } from "./pool-earned-work.mjs";
import { listenSoftware, softwareLimits, softwareShare } from "./pool-earned-software.mjs";

const minerAddress = "bcrt1q" + "z".repeat(32) + "gyzy8e";
const serviceAddress = "bcrt1q" + "p".repeat(32) + "mlndth";
const settings = { minerAddress, serviceAddress, password: randomBytes(32).toString("hex") };
const mount = "7 6 0:17 /chain /run/bwg-chain ro,relatime - tmpfs tmpfs rw";
const env = {
  BWG_SPLIT_NETWORK: "regtest",
  BWG_EARNED_BOARD: "601",
  BWG_POOL_UPSTREAM_PASSWORD: settings.password,
  MINER_ADDRESS: minerAddress,
  SERVICE_ADDRESS: serviceAddress,
  MINER_SCRIPT: payoutScript(minerAddress),
  SERVICE_SCRIPT: payoutScript(serviceAddress),
};
const token = "0123456789abcdef".repeat(4);
const vector = issueJob(sessionTerms(settings), token, 1700000000, softwareLimits, 0x1fffe000);
const submit = [minerAddress, vector.id, "11".repeat(8), "6553f100", "00000112", "00002000"];

test("requires a separate adapter credential, board profile and two verified regtest destinations", () => {
  // Arrange
  const invalid = [
    { BWG_SPLIT_NETWORK: "mainnet" },
    { BWG_EARNED_BOARD: "software" },
    { BWG_EARNED_BOARD: "unknown" },
    { BWG_POOL_UPSTREAM_PASSWORD: "x" },
    { MINER_ADDRESS: serviceAddress },
    { SERVICE_ADDRESS: "bc" + serviceAddress.slice(4) },
    { MINER_SCRIPT: "0014" + "ff".repeat(20) },
    { SERVICE_SCRIPT: "0014" + "ab".repeat(20) },
  ];
  // Act and assert
  assert.equal(earnedConfig(env, "regtest\n", mount).board, "601");
  assert.equal(earnedConfig({ ...env, BWG_EARNED_BOARD: "205" }, "regtest", mount).board, "205");
  for (const change of invalid) assert.throws(() => earnedConfig({ ...env, ...change }, "regtest", mount));
  assert.throws(() => earnedConfig(env, "mainnet", mount));
  assert.throws(() => earnedConfig(env, "regtest", mount.replace(" ro,", " rw,")));
});

test("the staged target remains hard and work agrees with Gate for each board", () => {
  // Arrange
  for (const [difficulty, work, count] of [[256, 1_099_528_405_248n, 64n], [512, 2_199_056_810_496n, 32n]]) {
    // Act
    const job = issueJob(sessionTerms(settings), token, 1700000000, stagedLimits(difficulty === 512 ? "601" : "205"), 0x1fffe000);
    // Assert
    assert.equal(job.params[1], "00".repeat(32));
    assert.equal(job.params[6], "17010000");
    assert.equal(job.work, work);
    assert.ok(work * (count - 1n) < 2n ** 46n && work * count >= 2n ** 46n);
    assert.deepEqual(checkShare(job, submit), { error: 23 });
    assert.throws(() => softwareShare({ job: job.params, difficulty }), /software-only/);
  }
});

test("matches the Gate renewal_tests.rs header, target classification and credited work", () => {
  // Arrange and act
  const result = checkShare(vector, submit);
  // Assert
  assert.deepEqual(result, {
    hash: "0030bdf4fe617d331839089117282aff91c5654fd4490b89486f025c3f9b76da",
    work: 429n,
  });
  assert.deepEqual(checkShare(vector, submit.with(4, "00000111")), { error: 23 });
});

test("rejects inconsistent worker, stale job, malformed fields and unnegotiated version bits", () => {
  // Arrange
  const changes = [
    [0, serviceAddress, 24],
    [1, "00000000", 21],
    [2, "00", 20],
    [3, "6553f101", 21],
    [4, "fffffffz", 20],
    [5, "80000000", 20],
    [5, 0, 20],
  ];
  // Act and assert
  for (const [index, value, error] of changes) {
    assert.deepEqual(checkShare(vector, submit.with(index, value)), { error });
  }
  assert.deepEqual(checkShare(vector, [...submit, "extra"]), { error: 20 });
  const unconfigured = issueJob(sessionTerms(settings), token, 1700000000, softwareLimits, 0);
  assert.deepEqual(checkShare(unconfigured, submit), { error: 20 });
});

test("software worker refuses an extra fee, mismatched recipient or easy network target", () => {
  // Arrange
  const job = vector.params;
  const input = { ...settings, extra1: vector.extra1, extra2: "11".repeat(8), difficulty: 1e-7 };
  // Act and assert
  assert.throws(() => softwareShare({ ...input, job: job.with(6, "207fffff") }));
  assert.throws(() => softwareShare({ ...input, job, serviceAddress: minerAddress }), /recipient/);
  const fee = job[3].replace("402c420600000000", "412c420600000000");
  assert.throws(() => softwareShare({ ...input, job: job.with(3, fee) }), /share mismatch/);
});

async function start(t) {
  const run = await listenSoftware(settings);
  t.after(() => run.close());
  return run;
}

function client(run) {
  const socket = connect(run.port, "127.0.0.1");
  socket.setTimeout(3000, () => socket.destroy(new Error("Verifier timed out")));
  const reader = createInterface({ input: socket })[Symbol.asyncIterator]();
  const read = async () => JSON.parse((await reader.next()).value);
  let id = 0;
  function send(method, params) {
    socket.write(JSON.stringify({ id: ++id, method, params }) + "\n");
  }
  async function request(method, params) {
    send(method, params);
    return read();
  }
  return { socket, reader, read, send, request };
}

async function activate(run) {
  const peer = client(run);
  const configured = await peer.request("mining.configure", [["version-rolling"], {}]);
  assert.equal(configured.result["version-rolling.mask"], "1fffe000");
  const subscription = await peer.request("mining.subscribe", ["test"]);
  const extra1 = subscription.result[1];
  const auth = await peer.request("mining.authorize", [minerAddress, settings.password]);
  assert.equal(auth.result, true);
  const difficulty = (await peer.read()).params[0];
  const job = (await peer.read()).params;
  const tx = Buffer.from(job[2] + extra1 + "00".repeat(subscription.result[2]) + job[3], "hex");
  checkPayout(tx, env.MINER_SCRIPT, env.SERVICE_SCRIPT);
  const share = (extra2 = "00".repeat(8)) => [
    minerAddress, job[0], extra2, job[7],
    softwareShare({ ...settings, job, extra1, extra2, difficulty }),
  ];
  return { ...peer, share };
}

test("wrong adapter secret or payout identity cannot obtain work", async (t) => {
  // Arrange
  for (const params of [[minerAddress, "x"], [serviceAddress, settings.password]]) {
    const run = await start(t);
    const peer = client(run);
    await peer.request("mining.subscribe", ["test"]);
    // Act
    const result = await peer.request("mining.authorize", params);
    // Assert
    assert.equal(result.error[0], 24);
    assert.equal((await peer.reader.next()).done, true);
    assert.equal(run.stats.expectedHashes, 0);
  }
});

test("one acknowledged share counts once across representation changes and reconnects", async (t) => {
  // Arrange
  const run = await start(t);
  const first = await activate(run);
  const params = first.share("ab".repeat(8));
  // Act
  const accepted = await first.request("mining.submit", params);
  const repeated = await first.request("mining.submit", [...params.with(2, "AB".repeat(8)), "00000000"]);
  first.socket.end();
  assert.equal((await first.reader.next()).done, true);
  const second = await activate(run);
  const replay = await second.request("mining.submit", params);
  // Assert
  assert.equal(accepted.result, true);
  assert.equal(repeated.error[0], 22);
  assert.equal(replay.error[0], 21);
  assert.deepEqual(run.stats, { sessions: 2, difficulty: 1e-7, accepted: 1, rejected: 2, expectedHashes: 429 });
});

test("the software budget seals at eight real shares and discards pipelined surplus", async (t) => {
  // Arrange
  const run = await start(t);
  const peer = await activate(run);
  const shares = Array.from({ length: 9 }, (_, n) => peer.share(n.toString(16).padStart(16, "0")));
  // Act
  for (const share of shares) peer.send("mining.submit", share);
  // Assert
  for (let index = 0; index < 8; index++) assert.equal((await peer.read()).result, true);
  // The adapter delivers outbox entries on a separate 250 ms tick. An EOF
  // before that tick can revoke the lease while the last entry is pending.
  await delay(550);
  assert.equal(peer.socket.readableEnded, false, "terminal reply was immediately followed by EOF");
  assert.equal(run.stats.accepted, 8);
  peer.socket.end();
  assert.equal((await peer.reader.next()).done, true);
  assert.deepEqual(await run.done, { sessions: 1, difficulty: 1e-7, accepted: 8, rejected: 0, expectedHashes: 3432 });
});

test("manual stop prevents any later acceptance", async (t) => {
  // Arrange
  const run = await start(t);
  const peer = await activate(run);
  // Act
  run.close();
  // Assert
  assert.equal((await peer.reader.next()).done, true);
  assert.equal((await run.done).expectedHashes, 0);
});

test("malformed or excessive input never contributes work", async (t) => {
  // Arrange
  for (const data of ["{bad}\n", "z".repeat(2049), "[]\n"]) {
    const run = await start(t);
    const peer = client(run);
    // Act
    peer.socket.write(data);
    // Assert
    assert.equal((await peer.reader.next()).done, true);
    assert.equal(run.stats.expectedHashes, 0);
  }
});

for (const [action, policy, power, shares] of [
  ["signup", "account-creation.standard.v1", 44, 8],
  ["renewal", "subscription_renewal_v1", 46, 32],
]) {
  test(action + " requires exactly the Gamma's first complete share crossing", () => {
    // Arrange
    const job = issueJob(sessionTerms(settings), token, 1700000000, stagedLimits("601"), 0);
    const shareWork = Number(job.work);
    const budget = 2 ** power;
    const stats = {
      action, policy, budget, difficulty: 512, sessions: 1, accepted: shares, rejected: 1,
      expectedHashes: shareWork * shares, terminal: "complete",
    };

    // Act
    const spec = m4Action(action);

    // Assert
    assert.equal(shareWork, 2_199_056_810_496);
    assert.deepEqual(spec, { action, policy, budget, difficulty: 512, shareWork, shares });
    assert.ok((shares - 1) * shareWork < budget && stats.expectedHashes >= budget);
    assert.equal(verifyM4Report(action, stats), stats);
    assert.throws(() => verifyM4Report(action === "signup" ? "renewal" : "signup", stats));
    for (const change of [
      { terminal: "running" }, { terminal: "timeout" }, { terminal: "stopped" },
      { accepted: shares - 1, expectedHashes: (shares - 1) * shareWork },
      { accepted: shares + 1, expectedHashes: (shares + 1) * shareWork },
      { sessions: 2 }, { policy: "different" }, { expectedHashes: budget },
      { difficulty: 1e-7 }, { budget: 429 }, { rejected: -1 },
    ]) assert.throws(() => verifyM4Report(action, { ...stats, ...change }));
  });

  test(action + " verifier offers one hard Gamma job and cannot reconnect or reuse credentials", async (t) => {
    // Arrange
    const password = randomBytes(32).toString("hex");
    const run = await listenM4({ minerAddress, serviceAddress, password, action });
    t.after(() => run.close());
    const peer = client(run);
    const subscription = await peer.request("mining.subscribe", []);
    const auth = await peer.request("mining.authorize", [minerAddress, password]);
    assert.equal(auth.result, true);

    // Act
    const difficulty = (await peer.read()).params[0];
    const job = (await peer.read()).params;
    const tx = Buffer.from(job[2] + subscription.result[1] + "00".repeat(subscription.result[2]) + job[3], "hex");
    const stale = await peer.request("mining.submit", [minerAddress, "expired", "00".repeat(8), job[7], "0".repeat(8)]);
    const duplicate = await peer.request("mining.authorize", [minerAddress, password]);

    // Assert
    assert.equal(difficulty, 512);
    assert.equal(job[1], "00".repeat(32));
    assert.equal(job[6], "17010000");
    checkPayout(tx, env.MINER_SCRIPT, env.SERVICE_SCRIPT);
    assert.throws(() => checkPayout(tx, env.SERVICE_SCRIPT, env.MINER_SCRIPT));
    assert.throws(() => softwareShare({ job, difficulty }), /software-only/);
    assert.equal(stale.error[0], 21);
    assert.equal(duplicate.error[0], 24);
    assert.equal((await peer.reader.next()).done, true);
    const report = await run.done;
    assert.equal(report.terminal, "stopped");
    assert.equal(report.expectedHashes, 0);
    assert.equal(report.budget, 2 ** power);
    assert.equal(report.sessions, 1);
    await assert.rejects(listenM4({
      ...settings, password, action: action === "signup" ? "renewal" : "signup",
    }), /new upstream credential/);
  });
}

test("M4 cannot select a scaled verifier, alternate profile, reused destination or arbitrary budget", async () => {
  // Arrange
  const request = { ...settings, action: "signup" };

  // Act and Assert
  for (const change of [
    { action: undefined }, { action: "both" }, { action: ["signup"] },
    { difficulty: 1e-7 }, { budget: 429 }, { lifetime: 0 }, { port: 3341 },
    { board: "205" }, { password: "not-a-secret" }, { minerAddress: serviceAddress },
    { serviceAddress: "bc" + serviceAddress.slice(4) }, { minerScript: env.SERVICE_SCRIPT },
  ]) await assert.rejects(listenM4({ ...request, ...change }));
});

test("scaled socket fixture keeps the terminal reply open past its work deadline and drops surplus", async (t) => {
  // Arrange. Lower target only in this transport test. Never pass this job through listenM4.
  const run = await startVerifier(sessionTerms(settings), {
    ...softwareLimits, singleSession: true, budget: 430, lifetime: 800,
  });
  t.after(() => run.close());
  const peer = await activate(run);
  const first = peer.share();
  const last = peer.share("01".repeat(8));
  const surplus = peer.share("02".repeat(8));

  // Act
  assert((await peer.request("mining.submit", first)).result);
  assert.equal((await peer.request("mining.submit", first)).error[0], 22);
  assert.equal(run.stats.terminal, "running");
  peer.send("mining.submit", last);
  peer.send("mining.submit", surplus);
  const delivered = await peer.read();
  await delay(900);

  // Assert
  assert.equal(delivered.result, true);
  assert.equal(peer.socket.readableEnded, false);
  peer.socket.end();
  assert.equal((await peer.reader.next()).done, true);
  const report = await run.done;
  assert.equal(report.terminal, "complete");
  assert.equal(report.accepted, 2);
  assert.equal(report.rejected, 1);
  assert.equal(report.expectedHashes, 858);
  assert.throws(() => verifyM4Report("signup", report));
});

test("an incomplete single-session verifier times out without granting success", async (t) => {
  // Arrange
  const run = await startVerifier(sessionTerms(settings), {
    ...softwareLimits, singleSession: true, lifetime: 500,
  });
  t.after(() => run.close());
  const peer = await activate(run);

  // Act
  assert((await peer.request("mining.submit", peer.share())).result);
  const report = await run.done;

  // Assert
  assert.equal(report.terminal, "timeout");
  assert.equal(report.expectedHashes, 429);
  assert.equal((await peer.reader.next()).done, true);
});
