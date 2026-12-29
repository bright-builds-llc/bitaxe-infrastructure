import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import test from "node:test";
import { connect } from "node:net";
import { endpoint } from "../rehearsal/worker.mjs";
import { startFront, COOKIE, HOST, ORIGIN } from "./front.mjs";

const local = "127.0.0.1";
const minerAddress = `bcrt1q${"z".repeat(32)}gyzy8e`;
const serviceAddress = `bcrt1q${"p".repeat(32)}mlndth`;
const token = "t".repeat(43);
const pilot = `__Host-fleet=${"p".repeat(43)}`;
const cookies = { cookie: `${pilot}; ${COOKIE}=${token}; unrelated=untrusted` };
const proof = { "bwg-claimant-proof": "test.proof.value" };
const challenge = `challenge_${"a".repeat(32)}`;
const base = `/v0/challenges/${challenge}`;
const work = `${base}/work-session/`;
const offer = "hydrapool_regtest_local";
const selection = {
  pool_offer_id: offer,
  payout_destination_type: "bitcoin_regtest_address",
  payout_destination: minerAddress,
};

function fixture(signup) {
  return {
    challenge_id: challenge,
    action_reference: (signup ? "action_" : "renewal_") + "b".repeat(32),
    action_policy: signup ? "account-creation.standard.v1" : "subscription_renewal_v1",
    relying_service_audience: ORIGIN,
    work_requirement: { expected_hashes: String(2 ** (signup ? 44 : 46)) },
    pool_offers: {
      signature: "synthetic",
      offers: [
        {
          offer_id: offer,
          endpoint,
          mining_transport: "stratum_v1",
          payout_requirements: { accepted_destination_types: ["bitcoin_regtest_address"] },
          reward_policy: {
            mode: "solo_direct_coinbase",
            service_destination: serviceAddress,
            selected_destination_basis_points: 9790,
            service_fee_basis_points: 210,
            pool_fee_basis_points: 0,
            accepted_work_creates_revenue_claim: false,
            creates_custodial_balance: false,
          },
        },
      ],
    },
  };
}

function send(port, path, body, extra = {}) {
  const headers = {
    host: HOST,
    ...(body ? { origin: ORIGIN, "content-type": "application/json" } : {}),
    ...extra,
  };
  return new Promise((resolve, reject) => {
    const req = request({ host: local, port, path, method: body ? "POST" : "GET", headers }, async (res) => {
      const chunks = [];
      for await (const chunk of res) chunks.push(chunk);
      resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() });
    });
    req.on("error", reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

async function trial(initial, run) {
  const descriptor = fixture(initial === "signup");
  const logs = [];
  let release;
  const pauseStream = new Promise((resolve) => {
    release = resolve;
  });
  let hold = false;
  const issue = initial === "signup" ? "/account-creation/challenge" : "/api/renewals";
  let phase = initial;
  async function listen(name) {
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      logs.push({ name, path: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
      res.setHeader("set-cookie", [
        `__Host-fleet=${req.url === "/api/logout" ? "" : token}; Path=/; Secure; HttpOnly`,
        "other=discard; Path=/",
      ]);
      if (req.url === `${base}/events`) {
        res.setHeader("content-type", "text/event-stream");
        res.write("data: first\n\n");
        if (hold) await pauseStream;
        res.end("data: second\n\n");
      } else if (req.url === issue) {
        res.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify(descriptor));
      } else res.end(name);
    });
    await new Promise((resolve) => server.listen(0, local, resolve));
    return server;
  }
  const gate = await listen("gate");
  const management = await listen("management");
  const front = await startFront({
    gate: gate.address().port,
    management: management.address().port,
    phase: () => phase,
    minerAddress,
    serviceAddress,
  });
  const call = (path, body, extra = cookies) => send(front.port, path, body, extra);
  let maybeClosed;
  const close = () => (maybeClosed ??= front.close());
  try {
    await run({
      call,
      logs,
      descriptor,
      issue,
      port: front.port,
      close,
      hold: () => {
        hold = true;
      },
      release,
      drain: () => {
        phase = "drain";
      },
    });
  } finally {
    release();
    await close();
    gate.close();
    management.close();
  }
}

test("Gate strips cookies and authority credentials while preserving claimant proof and signed bytes", async () => {
  await trial("signup", async ({ call, issue, logs }) => {
    // Arrange
    await call(issue, { claimant_key: "fixture" });
    // Act
    const reply = await call(`${work}pool-selection`, selection, {
      ...cookies,
      ...proof,
      authorization: "Bearer never-forward",
      "x-forwarded-host": "bad.invalid",
    });
    // Assert
    assert.equal(reply.status, 200);
    assert.equal(reply.headers["set-cookie"], undefined);
    assert.equal(logs[1].body, JSON.stringify(selection));
    assert.equal(logs[1].headers.origin, ORIGIN);
    assert.equal(logs[1].headers["bwg-claimant-proof"], proof["bwg-claimant-proof"]);
    for (const field of ["authorization", "cookie", "x-forwarded-host"])
      assert.equal(logs[1].headers[field], undefined);
  });
});

test("management sees only the trial cookie and cannot mutate the original pilot session", async () => {
  await trial("signup", async ({ call, logs }) => {
    // Arrange / Act
    await call("/api/session", null, { cookie: pilot });
    const login = await call("/api/passkey/finish", { enroll: false });
    const logout = await call("/api/logout", {});
    // Assert
    assert.equal(logs[0].headers.cookie, undefined);
    assert.equal(logs[1].headers.cookie, `__Host-fleet=${token}`);
    assert.deepEqual(login.headers["set-cookie"], [
      `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200; Secure`,
    ]);
    assert.deepEqual(logout.headers["set-cookie"], [
      `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Secure`,
    ]);
    const duplicate = await call("/api/session", null, { cookie: `${cookies.cookie}; ${COOKIE}=${token}` });
    assert.equal(duplicate.status, 400);
    assert.equal(logs.length, 3);
  });
});

test("noncanonical targets, callbacks, relay, device controls and hostile origins reach neither backend", async () => {
  await trial("signup", async ({ call, logs }) => {
    // Arrange / Act
    for (const path of [
      "/api/internal/grants",
      "/api/internal/renewals",
      "/subscription-renewal/challenge",
      "/subscription-renewal/status",
      "/api/pair",
      "/api/pair/challenge",
      "/api/revoke",
      "/api/account/close",
      "/api/relay",
      "/api/security/remove",
      "/api/renewals",
      "/v0/challenges",
      "/v0/admin",
      "/api/../api/session",
      "/api/%73ession",
      "//api/session",
      "/api/session?secret=1",
      "/api/session%2f..",
      "/assets/..%2findex.js",
      "/reference/subscription-renewal.html",
      "/dist/reference-page/other.js",
      "/account-creation/redeem",
    ]) {
      for (const body of [undefined, {}]) assert.equal((await call(path, body)).status, 404, path);
    }
    for (const headers of [
      { origin: "https://other.invalid" },
      { host: "elsewhere.invalid" },
      { "content-type": "text/plain" },
    ]) {
      assert.equal((await call("/api/logout", {}, headers)).status, 404);
    }
    // Assert
    assert.equal(logs.length, 0);
  });
});

test("signup uses one challenge, bound handoff and same-origin claim bridge", async () => {
  await trial("signup", async ({ call, issue, descriptor, logs }) => {
    // Arrange
    const ref = descriptor.action_reference;
    const start = await Promise.all([
      call(issue, { claimant_key: "one" }),
      call(issue, { claimant_key: "two" }),
    ]);
    // Act / Assert
    assert.deepEqual(start.map((r) => r.status).sort(), [201, 404]);
    assert.equal(logs.length, 1);
    for (const path of [
      "/reference/account-creation.html",
      "/dist/reference-page/reference-account-page-entry.js",
      "/reference/signup-bridge.js",
      "/terms",
      "/privacy",
      "/policies/operator",
      `/account-creation/outcomes/${ref}`,
    ]) {
      assert.equal((await call(path)).body, "gate");
    }
    for (const path of [
      `/signup?actionReference=${ref}`,
      "/assets/index-x_Y-123.js",
      "/assets/index-abc.css",
      "/api/session",
      "/api/security",
      "/api/fleet?period=24h",
    ])
      assert.equal((await call(path)).body, "management");
    for (const path of ["/api/signup/challenge", "/api/signup/unlock"]) {
      assert.equal((await call(path, { actionReference: "other" })).status, 404);
      assert.equal((await call(path, { actionReference: ref })).body, "management");
    }
    assert.equal((await call("/api/passkey/begin", { enroll: true, add: true })).body, "management");
    assert.equal((await call("/account-creation/redeem", { action_reference: ref })).body, "gate");
    assert.equal((await call("/account-creation/redeem", { action_reference: "other" })).status, 404);
    assert.equal((await call(`/signup?actionReference=${ref}&x=y`)).status, 404);
  });
});

test("renewal permits only its bound challenge and exact selected miner before starting work", async () => {
  await trial("renewal", async ({ call, issue, logs, descriptor }) => {
    // Arrange
    assert.equal((await call("/account-creation/challenge", {})).status, 404);
    assert.equal((await call(issue, {}, { cookie: pilot })).status, 401);
    assert.equal((await call(issue, {})).status, 201);
    assert.equal(logs[0].name, "management");
    // Act / Assert
    for (const change of [
      { payout_destination: serviceAddress },
      { payout_destination_type: "bitcoin_mainnet_address" },
      { pool_offer_id: "other" },
    ]) {
      assert.equal((await call(`${work}pool-selection`, { ...selection, ...change })).status, 404);
    }
    assert.equal((await call(`${work}start`, {})).status, 404);
    assert.equal((await call(`${work}pool-selection`, selection)).status, 200);
    assert.equal((await call(`${work.replace("a".repeat(32), "b".repeat(32))}start`, {})).status, 404);
    for (const action of ["start", "renew", "pause", "resume", "cancel"]) {
      assert.equal((await call(work + action, {})).body, "gate");
    }
    assert.equal((await call(`${base}/gate-pass`)).body, "gate");
    assert.equal(
      (await call("/subscription-renewal/redeem", { action_reference: descriptor.action_reference })).body,
      "gate",
    );
    const stream = await call(`${base}/events`);
    assert.equal(stream.body, "data: first\n\ndata: second\n\n");
  });
});

test("wrong action, target, payout or network fails closed before exposing a descriptor", async () => {
  for (const change of [
    (d) => {
      d.work_requirement.expected_hashes = "1";
    },
    (d) => {
      d.action_policy = "subscription_renewal_v1";
    },
    (d) => {
      d.pool_offers.offers[0].reward_policy.service_destination = minerAddress;
    },
    (d) => {
      d.pool_offers.offers[0].endpoint = "stratum+tcp://localhost:1/";
    },
  ]) {
    await trial("signup", async ({ call, issue, descriptor }) => {
      // Arrange
      change(descriptor);
      // Act / Assert
      assert.equal((await call(issue, {})).status, 502);
      assert.equal((await call(issue, {})).status, 404);
      assert.equal((await call(`${work}pool-selection`, selection)).status, 404);
    });
  }
});

test("drain keeps cancellation and original status checks, with no new work", async () => {
  await trial("renewal", async ({ call, issue, drain, descriptor }) => {
    // Arrange
    assert.equal((await call(issue, {})).status, 201);
    await call(`${work}pool-selection`, selection);
    // Act
    drain();
    // Assert
    for (const op of ["start", "renew", "resume"]) assert.equal((await call(work + op, {})).status, 404);
    for (const op of ["pause", "cancel"]) assert.equal((await call(work + op, {})).status, 200);
    assert.equal((await call("/api/renewals/status", {})).status, 200);
    assert.equal((await call("/api/subscription")).status, 200);
    assert.equal((await call(`/subscription-renewal/outcomes/${descriptor.action_reference}`)).status, 200);
    assert.equal(
      (await call("/subscription-renewal/redeem", { action_reference: descriptor.action_reference })).status,
      404,
    );
  });
});

function rawRequest(port, lines) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, local);
    socket.setTimeout(1500, () => socket.destroy(new Error("No reply")));
    socket.on("error", (error) => (error.code === "ECONNRESET" ? resolve("") : reject(error)));
    socket.once("data", (chunk) => {
      resolve(chunk.toString());
      socket.destroy();
    });
    socket.once("close", () => resolve(""));
    socket.once("connect", () => socket.write([...lines, "", ""].join("\r\n")));
  });
}

test("raw upgrades, CONNECT, mixed Host and encoded path variants fail closed", async () => {
  await trial("signup", async ({ port, logs }) => {
    // Arrange
    const host = `Host: ${HOST}`;
    const requests = [
      ["GET /api/relay HTTP/1.1", host, "Upgrade: websocket", "Connection: Upgrade"],
      ["GET /api/session HTTP/1.1", host, "Upgrade: websocket", "Connection: Upgrade"],
      ["CONNECT 127.0.0.1:8787 HTTP/1.1", host],
      ["GET /api/session HTTP/1.1", host, "Host: other.invalid"],
      ["GET /api/internal/../session HTTP/1.1", host],
      ["GET /api/internal/%2e%2e/session HTTP/1.1", host],
      [`GET https://${HOST}/api/session HTTP/1.1`, host],
    ];
    // Act / Assert
    for (const lines of requests) {
      const response = await rawRequest(port, lines);
      assert(!response || /^HTTP\/1.1 4/.test(response), `${lines[0]} unexpectedly succeeded`);
    }
    assert.equal(logs.length, 0);
  });
});

test("SSE delivers progress before the upstream closes", async () => {
  await trial("signup", async ({ port, call, issue, hold, release }) => {
    // Arrange
    await call(issue, {});
    hold();
    // Act / Assert
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("First event buffered until EOF")), 1800);
      const req = request({ host: local, port, path: `${base}/events`, headers: { host: HOST } }, (res) => {
        res.once("data", (chunk) => {
          clearTimeout(timeout);
          release();
          if (chunk.toString() === "data: first\n\n") resolve();
          else reject(new Error("Wrong event"));
          res.resume();
        });
      });
      req.once("error", reject);
      req.end();
    });
  });
});

test("configuration refuses known pilot ports, conflicting services and equal payouts", async () => {
  // Arrange
  const options = { phase: () => "signup", gate: 40100, management: 40101, minerAddress, serviceAddress };
  // Act / Assert
  for (const override of [
    { gate: 8080 },
    { management: 8787 },
    { gate: 40101 },
    { gate: "40100" },
    { minerAddress: serviceAddress },
  ]) {
    await assert.rejects(startFront({ ...options, ...override }));
  }
});

test("teardown closes a live event stream without waiting for the Gate", async () => {
  await trial("signup", async ({ call, port, issue, hold, close, release }) => {
    // Arrange
    await call(issue, {});
    hold();
    const started = new Promise((resolve, reject) => {
      const req = request({ host: local, port, path: `${base}/events`, headers: { host: HOST } }, (res) => {
        res.once("data", resolve);
        res.on("error", reject);
        res.resume();
      });
      req.once("error", reject);
      req.end();
    });
    await started;
    // Act / Assert
    let timer;
    try {
      await Promise.race([
        close(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Teardown blocked on SSE")), 1500);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      release();
    }
  });
});
