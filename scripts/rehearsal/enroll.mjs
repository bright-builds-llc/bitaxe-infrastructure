// Only for an operator-run regtest with a private local test mailbox.
import { createRequire } from "node:module";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  constants,
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import {
  hostname,
  endpoint,
  payoutScript,
  startWorker,
  requireCondition as check,
} from "./worker.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { chromium } = createRequire(join(root, "../bitaxe-worker-management/package.json"))(
  "playwright-core",
);
const runtime = join(root, ".codex/rehearsal");
const origin = "https://" + hostname;
const expected = "17592186044416";
let stage = "input",
  browser,
  socket;
function phase(next) {
  stage = next;
  console.log(stage);
}
function privateInput(name) {
  const fd = openSync(join(runtime, name), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    check(
      stat.isFile() && stat.uid === process.getuid() && !(stat.mode & 0o077) && stat.size <= 4096,
      "private input required",
    );
    return readFileSync(fd, "utf8").trim();
  } finally {
    closeSync(fd);
  }
}
function writeMarker(name, value) {
  writeFileSync(join(runtime, name), value, { mode: 0o600, flag: "wx" });
}
function forwarded(name) {
  const raw = process.env[name];
  if (!raw) return undefined;
  check(/^\d{4,5}$/.test(raw) && Number(raw) >= 1024 && Number(raw) <= 65535, "invalid forward");
  return Number(raw);
}

async function main() {
  const input = JSON.parse(privateInput("input.json"));
  payoutScript(input.minerAddress);
  payoutScript(input.serviceAddress);
  check(
    input.minerAddress !== input.serviceAddress &&
      /^[A-Za-z0-9+.\x2d_]+@example\.invalid$/.test(input.email),
    "invalid test settings",
  );
  const codeFile = join(runtime, "code");
  check(
    !["pending.json", "mail-ready", "code"].some((f) => existsSync(join(runtime, f))),
    "clear previous markers",
  );
  const port = forwarded("REHEARSAL_HTTPS_PORT");
  const stratumPort = forwarded("REHEARSAL_STRATUM_PORT");
  phase("Launching isolated Chrome");
  browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: port
      ? ["--no-proxy-server", "--host-resolver-rules=MAP " + hostname + ":443 127.0.0.1:" + port]
      : [],
  });
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(25_000);
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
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
  phase("Opening reference signup");
  const opened = await page.goto(origin + "/reference/account-creation.html");
  check(opened.ok() && new URL(page.url()).origin === origin, "page unavailable");
  await page.locator("#payout-address").fill(input.minerAddress);
  phase("Creating standard worker challenge");
  const [reply] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url() === origin + "/account-creation/challenge" && res.request().method() === "POST",
    ),
    page.locator("#use-stratum-worker").click(),
  ]);
  check(reply.ok(), "challenge unavailable");
  const desc = await reply.json();
  const offer = desc.pool_offers.offers[0],
    policy = offer.reward_policy;
  check(
    /^challenge_[a-f0-9]{32}$/.test(desc.challenge_id) &&
      /^action_[a-f0-9]{32}$/.test(desc.action_reference),
    "unexpected reference",
  );
  check(
    desc.work_requirement.expected_hashes === expected &&
      desc.pool_offers.signature &&
      offer.offer_id.startsWith("hydrapool_regtest_") &&
      offer.endpoint === endpoint &&
      policy.selected_destination_basis_points === 9790 &&
      policy.pool_fee_basis_points === 0 &&
      policy.service_fee_basis_points === 210 &&
      policy.service_destination === input.serviceAddress,
    "unexpected offer",
  );
  phase("Checking signed disclosure");
  const widget = page.locator("bwg-work-gate");
  const primary = widget.locator("[data-action=primary]");
  await primary.waitFor({ state: "visible" });
  const field = async (key) =>
    (await widget.locator("[data-field=" + key + "]").textContent()).trim();
  check(
    (await field("work")) === expected &&
      (await field("reward")).startsWith("97.90%") &&
      (await field("service-fee")).startsWith("2.10% to " + input.serviceAddress + " ") &&
      (await field("pool-fee")) === "0.00%" &&
      (await field("payout")) === input.minerAddress,
    "disclosure mismatch",
  );
  await primary.click();
  phase("Reading the short-lived Stratum settings");
  const settings = page.locator("#stratum-settings");
  await settings.waitFor({ state: "visible" });
  const value = (key) => settings.locator("[data-field=" + key + "]").textContent();
  phase("Connecting authenticated TLS worker and checking coinbase");
  socket = await startWorker(
    {
      endpoint: await value("endpoint"),
      username: await value("username"),
      password: await value("password"),
    },
    input,
    stratumPort,
  );
  phase("Share accepted. Waiting for Authority verified progress");
  const progress = widget.locator("progress");
  const deadline = Date.now() + 30_000;
  let verified = 0;
  while (Date.now() < deadline && !verified) {
    verified = await progress.evaluate((el) => el.value);
    if (!verified) await delay(200);
  }
  check(verified > 0 && verified < Number(expected), "no verified partial progress");
  check(!socket.destroyed, "lease disconnected before progress");
  const redemption = page.waitForResponse(
    (res) => res.url() === origin + "/account-creation/redeem" && res.request().method() === "POST",
    { timeout: 240_000 },
  );
  writeMarker(
    "pending.json",
    JSON.stringify({ challengeId: desc.challenge_id, actionReference: desc.action_reference }),
  );
  phase("Verified real regtest work. Awaiting operator threshold fixture (240 s)");
  const accepted = await redemption;
  check(accepted.status() === 200, "redemption failed");
  socket.destroy();
  phase("Pass redeemed. Awaiting authenticated signup unlock");
  await page.waitForURL(
    (url) =>
      url.origin === origin &&
      url.pathname === "/signup" &&
      url.searchParams.get("actionReference") === desc.action_reference,
  );
  await page.getByLabel("Email address").fill(input.email);
  await page.getByRole("button", { name: "Send verification code" }).click();
  await page.getByLabel("Verification code").waitFor();
  writeMarker("mail-ready", "ready\n");
  phase("Verification queued. Awaiting private mailbox code (240 s)");
  const until = Date.now() + 240_000;
  while (!existsSync(codeFile) && Date.now() < until) await delay(500);
  const code = privateInput("code");
  unlinkSync(codeFile);
  check(/^\d{8}$/.test(code), "code unavailable");
  phase("Verifying mailbox and enrolling disposable passkey");
  await page.getByLabel("Verification code").fill(code);
  await page.getByRole("button", { name: "Verify email" }).click();
  await page.getByRole("button", { name: "Create passkey" }).click();
  await page.getByText("Your fleet", { exact: true }).waitFor();
  await page.getByText("Sign out", { exact: true }).click();
  await page.getByRole("button", { name: "Sign in with a passkey" }).click();
  await page.getByText("Your fleet", { exact: true }).waitFor();
  const fleet =
    process.env.REHEARSAL_FLEET === "1"
      ? await (await import("./fleet.mjs")).rehearseFleet(page, phase)
      : undefined;
  console.log(
    JSON.stringify({
      network: "regtest",
      transport: "tls",
      realCreditedBeforeFixture: verified,
      thresholdFixture: true,
      redemption: 200,
      verifiedMailbox: true,
      passkeyLogin: true,
      fleet,
    }),
  );
}

try {
  await main();
} catch {
  console.error("Regtest enrollment failed during " + stage);
  process.exitCode = 1;
} finally {
  socket?.destroy();
  await browser?.close();
}
