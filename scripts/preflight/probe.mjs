// Only the browser simulation receives session credentials. The network peer is fixed.
import { connect } from "node:tls";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { hostname, endpoint, checkPayout, payoutScript } from "../rehearsal/worker.mjs";

const { chromium } = createRequire(resolve("../bitaxe-worker-management/package.json"))(
  "playwright-core",
);
const origin = "https://" + hostname;
const input = JSON.parse(readFileSync(0, "utf8"));
const scripts = [payoutScript(input.miner), payoutScript(input.service)];
const directory = ".codex/preflight/";
const expected = JSON.parse(readFileSync(directory + "page.json", "utf8"));
let stage;
function requireCheck(value) {
  if (!value) throw new Error("failed check");
}

async function job(settings) {
  requireCheck(settings.endpoint === endpoint && settings.username && settings.password);
  const socket = connect({
    host: hostname,
    port: 3334,
    servername: hostname,
    rejectUnauthorized: true,
    minVersion: "TLSv1.2",
  });
  const timeout = setTimeout(() => socket.destroy(), 12000);
  const send = (id, method, params) => socket.write(JSON.stringify({ id, method, params }) + "\n");
  socket.once("secureConnect", () => send(1, "mining.subscribe", ["isolated-probe/1"]));
  const lines = createInterface({ input: socket });
  let sub, auth, difficulty, work;
  try {
    for await (const line of lines) {
      const item = JSON.parse(line);
      if (item.id === 1) {
        sub = item.result;
        requireCheck(sub && Number.isInteger(sub[2]) && sub[2] > 0 && sub[2] <= 32);
        send(2, "mining.authorize", [settings.username, settings.password]);
      }
      if (item.id === 2) auth = item.result;
      if (item.method === "mining.set_difficulty") difficulty = item.params[0];
      if (item.method === "mining.notify") work = item.params;
      if (!auth || !work || !difficulty) continue;
      requireCheck(difficulty === 4096 && work[1] === "00".repeat(32) && work[6] === "17010000");
      checkPayout(Buffer.from(work[2] + sub[1] + "00".repeat(sub[2]) + work[3], "hex"), ...scripts);
      clearTimeout(timeout);
      return socket;
    }
    throw new Error("missing job");
  } catch (error) {
    socket.destroy();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function run(browser, board) {
  let client,
    stop = false,
    windowError = false;
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(14000);
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  await page.exposeFunction("simulatedStart", async (settings) => {
    stage = "TLS job";
    client = await job(settings);
    stage = "signed renewal";
  });
  await page.exposeFunction("simulatedStop", () => {
    stop = true;
    client?.destroy();
  });
  await page.addInitScript({ path: directory + "sim-" + board + ".js" });
  page.on("pageerror", () => {
    windowError = true;
  });
  try {
    stage = "configuration";
    const opened = await page.goto(origin + "/reference/account-creation.html");
    requireCheck(opened.ok());
    stage = "matching page";
    const config = await page.locator("#bwg-reference-config").textContent();
    requireCheck(JSON.stringify(JSON.parse(config)) === JSON.stringify(expected));
    // Require the injected serial stub before any gesture that could open a port.
    stage = "serial isolation";
    requireCheck(await page.evaluate(() => window.readSimulation().simulated));
    stage = "CPU control";
    requireCheck(await page.locator("#use-stratum-worker").isHidden());
    stage = "simulated USB admission";
    await page.locator("#payout-address").fill(input.miner);
    await page.locator("#connect-bitaxe").click();
    const gate = page.locator("bwg-work-gate");
    const primary = gate.locator("[data-action=primary]");
    await primary.waitFor({ state: "visible" });
    stage = "worker and split disclosure";
    const field = async (key) => (await gate.locator("[data-field=" + key + "]").textContent()).trim();
    requireCheck((await field("workers")).includes(board));
    requireCheck(
      (await field("reward")).startsWith("97.90%") &&
        (await field("service-fee")).startsWith("2.10% to " + input.service + " ") &&
        (await field("pool-fee")) === "0.00%" &&
        (await field("payout")) === input.miner,
    );
    stage = "lease";
    await primary.click();
    await page.waitForFunction(() => window.readSimulation().renewals > 0, null, { timeout: 40000 });
    requireCheck(client && !client.destroyed && !stop);
    stage = "cancel";
    await gate.locator("[data-action=cancel]").click();
    await gate.locator("[data-action=confirm-cancel]").click();
    await page.waitForFunction(() => window.readSimulation().closed);
    const state = await page.evaluate(() => window.readSimulation());
    requireCheck(
      stop &&
        state.leases === 1 &&
        state.renewals >= 1 &&
        state.restored &&
        !state.rejections.length &&
        !windowError,
    );
    console.log(
      JSON.stringify({
        board,
        simulated: true,
        transport: "TLS",
        difficulty: 4096,
        leases: state.leases,
        renewals: state.renewals,
        restored: state.restored,
        portClosed: state.closed,
        submits: 0,
      }),
    );
  } catch {
    const state = await page.evaluate(() => window.readSimulation?.());
    console.error(JSON.stringify({ board, stage, windowError, state }));
    process.exitCode = 1;
  } finally {
    client?.destroy();
    await context.close();
  }
}
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const board of ["601", "205"]) {
    await run(browser, board);
    if (process.exitCode) break;
  }
} finally {
  await browser.close();
}
