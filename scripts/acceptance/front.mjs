// Loopback only. The TLS listener sends the original relay directly to its paired pilot.
import { createServer, request } from "node:http";
import { endpoint, hostname, payoutScript } from "../rehearsal/worker.mjs";
import { m4Action } from "../preflight/m4.mjs";

export const HOST = hostname;
export const ORIGIN = `https://${HOST}`;
export const COOKIE = "__Host-m4-fleet";
const local = "127.0.0.1";
const maxBody = 65_536;
const pilotPorts = new Set([8080, 8787]);
const cookieRoutes = new Set([
  "/api/passkey/finish",
  "/api/signup/unlock",
  "/api/signup/verify",
  "/api/logout",
]);
const managementReads = new Set([
  "/",
  "/api/health",
  "/api/session",
  "/api/subscription",
  "/api/security",
  "/api/fleet",
  "/api/fleet?period=24h",
  "/api/fleet?period=30d",
]);
const gateReads = new Set([
  "/policies/operator",
  "/terms",
  "/privacy",
  "/dist/reference-page/reference-account-page-entry.js",
]);
const signupWrites = new Set([
  "/api/signup/challenge",
  "/api/signup/unlock",
  "/api/signup/email",
  "/api/signup/verify",
]);
const passkeyWrites = new Set(["/api/passkey/begin", "/api/passkey/finish"]);
const protocol =
  /^\/v0\/challenges\/(challenge_[0-9a-f]{32})\/(events|gate-pass|work-session\/(?:pool-selection|start|pause|resume|renew|cancel))$/;

function deny(response, status = 404) {
  if (response.destroyed || response.writableEnded) return;
  if (response.headersSent) return response.destroy();
  response.writeHead(status, { "cache-control": "no-store", "content-type": "application/json" });
  response.end('{"error":"Trial request unavailable"}');
}

function trusted(req) {
  const { host, origin, upgrade } = req.headers;
  if (host !== HOST || upgrade || (origin !== undefined && origin !== ORIGIN)) return false;
  const names = req.rawHeaders.filter((_, index) => index % 2 === 0).map((name) => name.toLowerCase());
  if (
    names.filter((name) => name === "host").length !== 1 ||
    names.filter((name) => name === "origin").length > 1
  )
    return false;
  if (![undefined, "none", "same-origin"].includes(req.headers["sec-fetch-site"])) return false;
  if (req.method === "POST") {
    return (
      origin === ORIGIN &&
      req.headers["content-type"] === "application/json" &&
      !req.headers["content-encoding"]
    );
  }
  return req.method === "GET" && !req.headers["transfer-encoding"] && !Number(req.headers["content-length"]);
}

function trialCookie(header = "") {
  const pairs = header
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${COOKIE}=`));
  if (!pairs.length) return "";
  const token = pairs[0].slice(COOKIE.length + 1);
  if (pairs.length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error("Ambiguous trial cookie");
  return `__Host-fleet=${token}`;
}

function replyHeaders(reply, management) {
  const headers = {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  };
  for (const name of ["content-type", "content-security-policy", "content-encoding"]) {
    if (reply.headers[name]) headers[name] = reply.headers[name];
  }
  if (!management) return headers;
  const cookies = reply.headers["set-cookie"] ?? [];
  for (const cookie of cookies) {
    const match = /^__Host-fleet=([A-Za-z0-9_-]{43}|);/.exec(cookie);
    if (!match) continue;
    if (headers["set-cookie"]) throw new Error("Ambiguous session response");
    headers["set-cookie"] =
      COOKIE +
      "=" +
      match[1] +
      "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" +
      (match[1] ? "43200" : "0") +
      "; Secure";
  }
  return headers;
}

// The Gate verifies the signatures. Check the trial scope before releasing a descriptor to a browser.
function descriptor(bytes, initial, serviceAddress) {
  const { policy, budget } = m4Action(initial);
  const body = JSON.parse(bytes.toString("utf8"));
  const offers = body.pool_offers?.offers;
  const offer = offers?.[0];
  const payout = offer?.reward_policy;
  const types = offer?.payout_requirements?.accepted_destination_types;
  const action = initial === "signup" ? /^action_[0-9a-f]{32}$/ : /^renewal_[0-9a-f]{32}$/;
  if (
    !/^challenge_[0-9a-f]{32}$/.test(body.challenge_id) ||
    !action.test(body.action_reference) ||
    body.action_policy !== policy ||
    body.relying_service_audience !== ORIGIN ||
    body.work_requirement?.expected_hashes !== String(budget) ||
    !Array.isArray(offers) ||
    offers.length !== 1 ||
    typeof body.pool_offers.signature !== "string" ||
    !body.pool_offers.signature ||
    !/^hydrapool_regtest_[a-zA-Z0-9_-]+$/.test(offer?.offer_id) ||
    offer.endpoint !== endpoint ||
    offer.mining_transport !== "stratum_v1" ||
    !Array.isArray(types) ||
    types.length !== 1 ||
    types[0] !== "bitcoin_regtest_address" ||
    payout?.service_destination !== serviceAddress ||
    payout.mode !== "solo_direct_coinbase" ||
    payout.selected_destination_basis_points !== 9790 ||
    payout.service_fee_basis_points !== 210 ||
    payout.pool_fee_basis_points !== 0 ||
    payout.accepted_work_creates_revenue_claim !== false ||
    payout.creates_custodial_balance !== false
  )
    throw new Error("Unexpected trial descriptor");
  return { challenge: body.challenge_id, action: body.action_reference, offer: offer.offer_id };
}

async function bounded(stream) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > maxBody) throw new Error("Body too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// Match the raw, origin-form target including the exact query. Never normalize it into a different API.
function route(path, method, body, state, phase, minerAddress) {
  const drain = phase === "drain";
  const signup = state.initial === "signup";
  const actionPath = signup ? "/account-creation" : "/subscription-renewal";
  const ref = state.bound?.action;
  if (method === "GET") {
    if (managementReads.has(path) || /^\/assets\/[A-Za-z0-9_-]+\.(?:css|js)$/.test(path)) return "management";
    if (ref && path === `${actionPath}/outcomes/${ref}`) return "gate";
    if (!drain && gateReads.has(path)) return "gate";
    if (!drain && path === `/reference${actionPath}.html`) return "gate";
    if (!drain && signup && ref && path === `/signup?actionReference=${ref}`) return "management";
    if (!drain && signup && path === "/reference/signup-bridge.js") return "gate";
  } else if (method === "POST") {
    if ((!drain && path === "/api/logout") || (!signup && path === "/api/renewals/status"))
      return "management";
    if (!drain && passkeyWrites.has(path) && (signup || (!body.enroll && !body.add))) return "management";
    if (!drain && signup && ref && signupWrites.has(path)) {
      if ((path.endsWith("/challenge") || path.endsWith("/unlock")) && body.actionReference !== ref) return;
      return "management";
    }
    if (!drain && !state.issued && path === (signup ? "/account-creation/challenge" : "/api/renewals")) {
      return "issue";
    }
    if (!drain && ref && path === `${actionPath}/redeem` && body.action_reference === ref) return "gate";
  }

  const match = protocol.exec(path);
  if (!match || match[1] !== state.bound?.challenge) return;
  const op = match[2];
  if (method === "GET") {
    if (op === "events" || (!drain && op === "gate-pass")) return "gate";
    return;
  }
  if (op === "work-session/pause" || op === "work-session/cancel") return "gate";
  if (drain) return;
  if (
    op === "work-session/pool-selection" &&
    body.pool_offer_id === state.bound.offer &&
    body.payout_destination_type === "bitcoin_regtest_address" &&
    body.payout_destination === minerAddress
  ) {
    return "select";
  }
  if (state.selected && ["work-session/start", "work-session/resume", "work-session/renew"].includes(op))
    return "gate";
}

function proxy({ gate, management, phase, minerAddress, serviceAddress }) {
  const initial = phase();
  if (!["signup", "renewal"].includes(initial)) throw new Error("A fresh trial requires an action");
  const state = { initial, issued: false, selected: false };
  let draining = false;
  function currentPhase() {
    if (phase() !== initial) draining = true;
    return draining ? "drain" : initial;
  }
  return async (req, res) => {
    try {
      if (!trusted(req)) return deny(res);
      if (Number(req.headers["content-length"]) > maxBody) return deny(res, 413);
      const bytes = req.method === "POST" ? await bounded(req) : Buffer.alloc(0);
      const body = bytes.length ? JSON.parse(bytes.toString("utf8")) : {};
      if (!body || Array.isArray(body) || typeof body !== "object") return deny(res, 400);
      const kind = route(req.url, req.method, body, state, currentPhase(), minerAddress);
      if (!kind) return deny(res);
      const fleet = kind === "management" || (kind === "issue" && initial === "renewal");
      const headers = { host: HOST };
      if (req.headers.origin) headers.origin = ORIGIN;
      if (req.method === "POST") {
        headers["content-type"] = "application/json";
        headers["content-length"] = bytes.length;
      }
      if (fleet) {
        const cookie = trialCookie(req.headers.cookie);
        if (cookie) headers.cookie = cookie;
        if (!cookie && kind === "issue") return deny(res, 401);
      } else {
        for (const name of ["accept", "bwg-claimant-proof", "last-event-id"]) {
          if (req.headers[name]) headers[name] = req.headers[name];
        }
      }
      // Reserve before dispatch. A timeout may have already issued work. Never create a second attempt.
      if (kind === "issue") state.issued = true;
      const upstream = request({
        host: local,
        port: fleet ? management : gate,
        method: req.method,
        path: req.url,
        headers,
      });
      upstream.on("error", () => deny(res, 502));
      res.on("close", () => upstream.destroy());
      upstream.on("response", async (reply) => {
        try {
          if (reply.statusCode >= 300 && reply.statusCode < 400) {
            reply.resume();
            return deny(res, 502);
          }
          const outgoing = replyHeaders(reply, fleet && cookieRoutes.has(req.url));
          if (kind === "issue" && reply.statusCode < 300) {
            const result = await bounded(reply);
            const bound = descriptor(result, initial, serviceAddress);
            if (currentPhase() !== initial) return deny(res, 409);
            state.bound = bound;
            res.writeHead(reply.statusCode, outgoing);
            return res.end(result);
          }
          if (kind === "select" && reply.statusCode < 300) state.selected = true;
          reply.on("error", () => deny(res, 502));
          res.writeHead(reply.statusCode, outgoing);
          reply.pipe(res);
        } catch {
          reply.destroy();
          deny(res, 502);
        }
      });
      upstream.end(bytes);
    } catch {
      deny(res, 400);
    }
  };
}

/** Start one isolated signup or renewal. Change phase() to drain before stopping the listener. */
export async function startFront(options) {
  const { gate, management, minerAddress, serviceAddress } = options;
  if (
    ![gate, management].every(
      (port) => Number.isInteger(port) && port > 1024 && port <= 65535 && !pilotPorts.has(port),
    ) ||
    gate === management
  ) {
    throw new Error("Expected two distinct loopback ports");
  }
  if (payoutScript(minerAddress) === payoutScript(serviceAddress))
    throw new Error("Expected distinct regtest destinations");
  const server = createServer(proxy(options));
  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  const reject = (_req, socket) => socket.destroy();
  server.on("upgrade", reject);
  server.on("connect", reject);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, local, () => {
      server.off("error", reject);
      resolve();
    });
  });
  return {
    port: server.address().port,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
