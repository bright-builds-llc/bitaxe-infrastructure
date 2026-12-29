// Software guest only. No serial chooser, operator profile, DNS or external browser traffic.
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { X509Certificate, createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { accountPage, checkOffer, enroll } from "../rehearsal/m3/journey.mjs";
import { checkJob } from "../rehearsal/m3/check-job.mjs";
import { hostname } from "../rehearsal/worker.mjs";

const { chromium } = createRequire(resolve("../bitaxe-worker-management/package.json"))("playwright-core");
const tmp = process.env.M3_TMP;
const origin = "https://" + hostname;
const cert = readFileSync(tmp + "/cert");
const pin = createHash("sha256")
  .update(
    new X509Certificate(cert).publicKey.export({
      type: "spki",
      format: "der",
    }),
  )
  .digest("base64");
const [mode, minerAddress, serviceAddress] = process.argv.slice(2);
const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: [
    "--no-proxy-server",
    "--ignore-certificate-errors-spki-list=" + pin,
    "--host-resolver-rules=MAP " + hostname + ":443 127.0.0.1:14443, MAP * ~NOTFOUND",
  ],
});
let cdp, primary;
const settings = {
  browser,
  minerAddress,
  serviceAddress,
  otherRecipientStatus: 403,
  simulator: tmp + "/sim-601.js",
  onAuthenticator(session, id) {
    cdp = session;
    primary = id;
  },
  work: (credentials) =>
    checkJob(credentials, {
      port: 13334,
      cert,
      minerAddress,
      serviceAddress,
      difficultyTarget: mode === "fixture" ? 1e-7 : 512,
    }),
  deliver: (challenge) => console.log("delivery " + challenge),
  mailbox: () => signal("code"),
};

async function signal(name) {
  for (let i = 0; i < 600; i++) {
    if (existsSync(tmp + "/" + name)) return readFileSync(tmp + "/" + name, "utf8");
    await sleep(100);
  }
  throw new Error("Missing handoff " + name);
}

function diagnose(page) {
  page.on("response", (res) => {
    if (res.status() >= 400)
      console.log("HTTP", res.status(), new URL(res.url()).pathname.replace(/\w+_[a-f0-9]{32}/g, "ref"));
  });
}

async function inspect(page, renewal) {
  let socket;
  const gate = page.locator("bwg-work-gate");
  await page.exposeFunction("simulatedStart", async (credentials) => {
    socket = await checkJob(credentials, {
      port: 13334,
      cert,
      minerAddress,
      serviceAddress,
      difficultyTarget: 512,
    });
  });
  await page.exposeFunction("simulatedStop", () => {
    socket?.destroy();
  });
  const path = renewal ? "/api/renewals" : "/account-creation/challenge";
  await page.locator("#payout-address").fill(minerAddress);
  const [reply] = await Promise.all([
    page.waitForResponse(origin + path),
    page.locator("#connect-bitaxe").click(),
  ]);
  assert(reply.ok(), "Missing descriptor");
  checkOffer(await reply.json(), renewal, serviceAddress);
  const start = gate.locator("[data-action=primary]");
  await start.waitFor({ timeout: 6000 }).catch(async (error) => {
    const status = await page.locator("#connect-status").innerText();
    console.log("Gate status", status.replace(/[a-zA-Z0-9_-]{25,}/g, "ref").slice(0, 140));
    throw error;
  });
  assert.match(await gate.locator("[data-field=workers]").innerText(), /601/);
  await start.click();
  for (let i = 0; i < 120 && !socket; i++) await sleep(100);
  assert(socket && !socket.destroyed, "Missing full difficulty job");
  await page.waitForFunction(() => window.readSimulation().leases === 1);
  await page.waitForFunction(() => window.readSimulation().renewals === 1, null, { timeout: 37000 });
  await gate.locator("[data-action=cancel]").click();
  await gate.locator("[data-action=confirm-cancel]").click();
  await page
    .waitForFunction(() => window.readSimulation().closed && !!window.readSimulation().restored, null, {
      timeout: 5000,
    })
    .catch(async (error) => {
      const { commands, closed, renewals } = await page.evaluate(() => window.readSimulation());
      console.log("Incomplete stop", commands, closed, renewals);
      throw error;
    });
  const sim = await page.evaluate(() => window.readSimulation());
  assert.equal(sim.leases, 1);
  assert.equal(socket.destroyed, true);
  assert.equal(sim.restored, "cancelled");
  assert.equal(sim.renewals, 1);
  console.log("Hard job checked and canceled", renewal ? "renewal" : "signup", sim.restored);
}

async function run() {
  const page = await accountPage(settings);
  diagnose(page);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page
    .context()
    .addCookies([{ name: "__Host-fleet", value: "x".repeat(43), url: origin, secure: true }]);
  if (mode === "signup") {
    await page.goto(origin + "/reference/account-creation.html");
    return inspect(page, false);
  }
  await enroll(page, settings, "owner@journey.invalid");
  assert.equal(await button("+ Pair miner").count(), 0);
  await button("Account settings").click();
  await page.getByLabel("Backup passkey name").fill("Trial backup");
  await button("Verify before adding").click();
  await button("Save backup passkey").waitFor();
  await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: primary });
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await button("Save backup passkey").click();
  await page.getByText("Backup saved.", { exact: false }).waitFor();
  await button("Sign out").click();
  await button("Sign in with a passkey").click();
  await page.getByText("Your fleet").waitFor();
  console.log("backup verified");
  await signal("next");
  await page.reload();
  await button("Renew account").click();
  const [next] = await Promise.all([
    page.context().waitForEvent("page"),
    page.getByRole("link", { name: /Review terms in Gate/ }).click(),
  ]);
  diagnose(next);
  await inspect(next, true);
  const cookies = await page.context().cookies();
  assert(cookies.some((c) => c.name === "__Host-fleet" && c.value === "x".repeat(43)));
  assert(cookies.some((c) => c.name === "__Host-m4-fleet" && c.httpOnly && c.secure));
}
try {
  await run();
} finally {
  await browser.close();
}
