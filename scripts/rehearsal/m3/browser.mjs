// Loopback HTTPS and TLS. No real DNS, serial chooser, browser profile or trust changes.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { createServer as https } from "node:https";
import { request as forward } from "node:http";
import { connect as tcp } from "node:net";
import { createServer, connect } from "node:tls";
import { X509Certificate, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { hostname, endpoint, payoutScript, checkPayout } from "../worker.mjs";
import { journey } from "./journey.mjs";
import { softwareShare } from "../../preflight/pool-earned-software.mjs";

const { chromium } = createRequire(resolve("../bitaxe-worker-management/package.json"))("playwright-core");
const tmp = process.env.M3_TMP;
const input = createInterface({ input: process.stdin });
const config = JSON.parse(await new Promise((resolve) => input.once("line", resolve)));
input.close();
process.stdin.pause();
const { front, proxy, management, token, minerAddress, serviceAddress, renewed, recovery } = config;
const origin = "https://" + hostname;
const local = "127.0.0.1";
const tls = { key: readFileSync(tmp + "/key"), cert: readFileSync(tmp + "/cert") };
const pin = createHash("sha256")
  .update(new X509Certificate(tls.cert).publicKey.export({ type: "spki", format: "der" }))
  .digest("base64");
let dropNextRedemption = false,
  responseDropped = false;
const web = https(tls, (req, res) => {
  if (req.headers.host !== hostname || /^\/api\/internal/i.test(req.url)) {
    res.writeHead(404).end();
    return;
  }
  const api = req.url.startsWith("/api/") || (config.journey &&
    (["/", "/signup"].includes(new URL(req.url, origin).pathname) || req.url.startsWith("/assets/")));
  const headers = { ...req.headers };
  if (!api) delete headers.cookie;
  const upstream = forward(
    { host: local, port: api ? management : front, method: req.method, path: req.url, headers },
    (reply) => {
      if (dropNextRedemption && req.url === "/subscription-renewal/redeem" && reply.statusCode === 200) {
        responseDropped = true;
        dropNextRedemption = false;
        reply.resume();
        res.destroy();
        return;
      }
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    },
  );
  res.on("close", () => upstream.destroy());
  upstream.on("error", () => res.destroy());
  req.pipe(upstream);
});
if (config.journey) {
  web.on("upgrade", (req, socket, head) => {
    if (req.url !== "/api/relay" || req.headers.host !== hostname || req.headers.origin !== origin ||
        req.headers.upgrade?.toLowerCase() !== "websocket") return socket.destroy();
    const relay = tcp(management, local);
    relay.on("error", () => socket.destroy());
    socket.on("error", () => relay.destroy());
    socket.on("close", () => relay.destroy());
    relay.write([
      "GET /api/relay HTTP/1.1", "Host: " + hostname, "Connection: Upgrade",
      "Upgrade: websocket", "Sec-WebSocket-Version: 13",
      "Sec-WebSocket-Key: " + req.headers["sec-websocket-key"], "", "",
    ].join("\r\n"));
    relay.write(head);
    socket.pipe(relay).pipe(socket);
  });
}
const stratum = createServer(tls, (socket) => {
  const adapter = tcp(proxy, local);
  socket.on("error", () => adapter.destroy());
  adapter.on("error", () => socket.destroy());
  socket.on("close", () => adapter.destroy());
  socket.pipe(adapter).pipe(socket);
});

async function work(settings) {
  assert.equal(settings.endpoint, endpoint);
  const socket = connect({
    host: local,
    servername: hostname,
    port: stratum.address().port,
    ca: tls.cert,
    minVersion: "TLSv1.2",
  });
  socket.setTimeout(50000, () => socket.destroy());
  const send = (id, method, params) => socket.write(JSON.stringify({ id, method, params }) + "\n");
  socket.once("secureConnect", () => send(1, "mining.subscribe", ["isolated-software/1"]));
  let sub,
    auth,
    difficulty,
    job,
    sent = false;
  for await (const line of createInterface({ input: socket })) {
    const msg = JSON.parse(line);
    if (msg.id === 1) {
      sub = msg.result;
      assert(sub);
      send(2, "mining.authorize", [settings.username, settings.password]);
    }
    if (msg.id === 2) auth = msg.result;
    if (msg.method === "mining.set_difficulty") difficulty = msg.params[0];
    if (msg.method === "mining.notify") job = msg.params;
    if (msg.id === 3) {
      assert.equal(msg.result, renewed);
      return socket;
    }
    if (!auth || !job || !difficulty || sent) continue;
    assert.equal(job[1], "00".repeat(32));
    assert.equal(job[6], "17010000");
    const extra1 = sub[1],
      extra2 = "00".repeat(sub[2]);
    checkPayout(
      Buffer.from(job[2] + extra1 + extra2 + job[3], "hex"),
      payoutScript(minerAddress),
      payoutScript(serviceAddress),
    );
    assert.equal(difficulty, renewed ? 1e-7 : 4096);
    const nonce = renewed
      ? softwareShare({ job, extra1, extra2, difficulty, minerAddress, serviceAddress })
      : "00000000";
    send(3, "mining.submit", [settings.username, job[0], extra2, job[7], nonce]);
    sent = true;
  }
  throw new Error("No share response");
}

async function exercise(browser, board, count, fault) {
  let socket, spend, challenge, failure;
  const context = await browser.newContext({ serviceWorkers: "block" });
  await context.addCookies([
    { name: "__Host-fleet", value: token, url: origin, secure: true, httpOnly: true, sameSite: "Strict" },
  ]);
  const page = await context.newPage();
  page.setDefaultTimeout(16000);
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  dropNextRedemption = renewed && board === "205";
  page.on("request", (req) => {
    if (req.url() === origin + "/subscription-renewal/redeem") spend = req.postData();
  });
  await page.exposeFunction("simulatedStart", async (settings) => {
    try {
      socket = await work(settings);
      console.log("start " + board);
    } catch (error) {
      failure = error;
      throw error;
    }
  });
  await page.exposeFunction("simulatedStop", () => {
    socket?.destroy();
    console.log("stop");
  });
  await page.addInitScript({ path: tmp + "/sim-" + board + ".js" });
  page.on("response", async (res) => {
    const path = new URL(res.url()).pathname;
    if (res.status() >= 400) console.log("HTTP", res.status(), path.split("/").slice(0, 3).join("/"));
    if (path === "/api/renewals" && res.ok()) challenge = (await res.json()).challenge_id;
    if (path === "/subscription-renewal/redeem") spend = res.request().postData();
  });
  const state = () =>
    page.evaluate(async () => (await fetch("/api/subscription", { cache: "no-store" })).json());
  try {
    const res = await page.goto(
      origin + "/reference/" + (renewed ? "subscription-renewal" : "account-creation") + ".html",
    );
    assert(res.ok());
    assert(await page.evaluate(() => window.readSimulation().simulated));
    const before = await state();
    if (renewed) {
      await page.evaluate(() => {
        window.progressChannel = new BroadcastChannel("bwg.renewal.progress.v1");
        window.progressChannel.onmessage = ({ data }) => {
          window.progressReport = data;
        };
      });
    }
    assert.equal(before.receipts.length, count);
    if (recovery) {
      assert.equal(before.status, count === 0 ? "lapsed" : "active");
      assert.equal(before.paused, count === 0);
    }
    await page.locator("#payout-address").fill(minerAddress);
    await page.locator("#connect-bitaxe").click();
    const gate = page.locator("bwg-work-gate");
    const primary = gate.locator("[data-action=primary]");
    await primary.waitFor({ state: "visible" });
    const field = (key) => gate.locator("[data-field=" + key + "]").innerText();
    assert((await field("workers")).includes(board));
    assert((await field("service-fee")).startsWith("2.10% to " + serviceAddress + " "));
    assert.equal(await field("payout"), minerAddress);
    assert.equal(await field("work"), String(renewed ? 2 ** 46 : 2 ** 44));
    if (fault === "expiry") {
      await page.route("**/work-session/renew", async (route) => {
        await page.waitForFunction(() => window.readSimulation().restored === "lease_expired", null, {
          timeout: 73000,
        });
        await route.abort();
      });
    }
    await primary.click();
    if (config.interruption) {
      await page.waitForFunction(() => window.progressReport?.verifiedHashes === "429");
      assert((await field("progress")).startsWith("429 of "));
      assert(socket && !socket.destroyed && challenge);
      const report = await page.evaluate(() => window.progressReport);
      assert(report.worker.includes(board) && report.actionReference === (await state()).pending.actionReference);
      console.log("interrupt");
      await page.waitForFunction(() => Boolean(window.readSimulation().restored), null, { timeout: 73000 });
      const sim = await page.evaluate(() => window.readSimulation());
      assert(["connectivity_lost", "control_failed", "lost_continuity", "lease_expired"].includes(sim.restored));
      assert.equal(sim.leases, 1);
      assert.equal(sim.renewals, 0);
      assert(!spend && socket.destroyed);
      const after = await state();
      assert.equal(after.expiresAt, before.expiresAt);
      assert.equal(after.receipts.length, 0);
      console.log(JSON.stringify({
        simulated: board, verified: 429, syntheticThreshold: false, interruption: true,
        restoration: sim.restored, renewals: 0, receipts: 0, expiryUnchanged: true,
      }));
      return;
    }
    if (fault) {
      await page.waitForFunction(() => window.readSimulation().leases === 1);
      if (fault === "disconnect") await page.evaluate(() => window.disconnectSimulation());
      await page.waitForFunction(() => Boolean(window.readSimulation().restored), null, { timeout: 73000 });
      const sim = await page.evaluate(() => window.readSimulation());
      assert.equal(sim.restored, fault === "expiry" ? "lease_expired" : "lost_continuity");
      assert.equal(sim.renewals, 0);
      assert.equal((await state()).expiresAt, before.expiresAt);
      assert.equal((await state()).receipts.length, 0);
      console.log(JSON.stringify({ simulated: board, fault, restoration: sim.restored, receipts: 0 }));
      return;
    }
    await page.waitForFunction(() => window.readSimulation().renewals > 0, null, { timeout: 37000 });
    assert(socket && !socket.destroyed);
    assert((await field("progress")).startsWith((renewed ? "429" : "0") + " of "));
    assert.equal((await state()).expiresAt, before.expiresAt);
    if (renewed) {
      assert(challenge);
      const report = await page.evaluate(() => window.progressReport);
      assert(report.worker.includes(board) && report.verifiedHashes === "429");
      assert.equal(report.actionReference, (await state()).pending.actionReference);
      console.log("delivery " + challenge);
      await gate
        .locator("[data-field=outcome]")
        .filter({ hasText: "Account renewed through" })
        .waitFor({ state: "visible", timeout: 35000 });
      assert(spend);
      assert.equal(responseDropped, board === "205");
      const replay = await page.evaluate(
        async (body) =>
          (
            await fetch("/subscription-renewal/redeem", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body,
            })
          ).status,
        spend,
      );
      assert(replay >= 400 && replay < 500);
    } else {
      await gate.locator("[data-action=cancel]").click();
      await gate.locator("[data-action=confirm-cancel]").click();
    }
    await page.waitForFunction(() => window.readSimulation().closed);
    const sim = await page.evaluate(() => window.readSimulation());
    assert(sim.restored && sim.leases === 1 && sim.rejections.length === 0);
    const after = await state();
    assert.equal(after.receipts.length, count + Number(renewed));
    const start = renewed ? Math.max(before.expiresAt, after.receipts[0].acceptedAt) : before.expiresAt;
    assert.equal(after.expiresAt, start + (renewed ? 30 * 86400000 : 0));
    if (recovery) {
      assert.equal(after.status, "active");
      assert.equal(after.paused, false);
      assert.equal(after.receipts[0].previousExpiresAt, before.expiresAt);
      assert.equal(count === 0, after.receipts[0].acceptedAt > before.expiresAt);
    }
    console.log(
      JSON.stringify({
        simulated: board,
        renewals: sim.renewals,
        restoration: sim.restored,
        verified: renewed ? 429 : 0,
        syntheticThreshold: renewed,
        responseDropped,
        receipts: after.receipts.length,
        from: before.expiresAt,
        to: after.expiresAt,
      }),
    );
  } catch (error) {
    console.error(
      "Failed on simulated",
      board,
      await page.locator("#connect-status").textContent({ timeout: 500 }),
      await page.locator("bwg-work-gate [data-field=error]").allTextContents(),
    );
    throw failure ?? error;
  } finally {
    socket?.destroy();
    await context.close();
  }
}
for (const server of [web, stratum]) await new Promise((resolve) => server.listen(0, local, resolve));
const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: [
    "--no-proxy-server",
    "--ignore-certificate-errors-spki-list=" + pin,
    "--host-resolver-rules=MAP " +
      hostname +
      ":443 " +
      local +
      ":" +
      web.address().port +
      ", MAP * ~NOTFOUND",
  ],
});
try {
  if (config.journey) {
    await journey({
      browser, origin, minerAddress, serviceAddress, work, simulator: tmp + "/sim-601.js",
      deliver: (challenge) => console.log("delivery " + challenge),
      checkExport: config.checkExport,
      mailbox: async (email) => {
        assert(/^(owner|peer)@journey\.invalid$/.test(email));
        const file = tmp + "/" + email;
        for (let i = 0; i < 100; i++) {
          try {
            return readFileSync(file, "utf8");
          } catch (error) {
            if (error.code !== "ENOENT") throw error;
          }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        throw new Error("Disposable mailbox empty");
      },
    });
  } else {
    await exercise(browser, "601", 0);
    if (!config.interruption) await exercise(browser, "205", Number(renewed));
  }
  if (!renewed) {
    await exercise(browser, "601", 0, "disconnect");
    await exercise(browser, "205", 0, "expiry");
  }
} finally {
  await browser.close();
  web.closeAllConnections();
  web.close();
  stratum.close();
}
