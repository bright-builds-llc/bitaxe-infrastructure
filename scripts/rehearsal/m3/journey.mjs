// Isolated Chrome only. The caller supplies the loopback mapping, software verifier and private mailbox.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pairFleet } from "../fleet.mjs";
import { endpoint, hostname } from "../worker.mjs";

const month = 30 * 86400000;
const origin = "https://" + hostname;
const phase = (message) => console.log("Journey:", message);
const api = (page, path, maybeBody) => page.evaluate(async ({ path, maybeBody }) => {
  const res = await fetch(path, maybeBody ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(maybeBody),
  } : { cache: "no-store" });
  return { status: res.status, data: res.ok ? await res.json() : null };
}, { path, maybeBody });

export async function accountPage({ browser, simulator, onAuthenticator }) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  context.setDefaultTimeout(20000);
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  // Gate uses a Web Serial work simulator. Management installs its separate signed pairing fixture.
  await context.addInitScript({
    content: 'if (location.pathname.startsWith("/reference/")) {\n' + readFileSync(simulator, "utf8") + "\n}",
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, automaticPresenceSimulation: true,
    },
  });
  onAuthenticator?.(cdp, authenticatorId);
  return page;
}

// Fail the first successful POST after the real service commits. No synthetic HTTP success.
async function dropRenewalReply(page, url) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: url, requestStage: "Response" }] });
  let dropped = false;
  cdp.on("Fetch.requestPaused", async ({ requestId, responseStatusCode }) => {
    if (!dropped && responseStatusCode === 200) {
      dropped = true;
      await cdp.send("Fetch.failRequest", { requestId, errorReason: "ConnectionClosed" });
    } else await cdp.send("Fetch.continueRequest", { requestId });
  });
  return async () => {
    await cdp.send("Fetch.disable");
    assert(dropped, "Renewal never committed before the injected response loss");
  };
}

/** Pin the disposable policies before requesting any work. Gate verifies the offer signature. */
export function checkOffer(descriptor, renewal, serviceAddress) {
  const offer = descriptor.pool_offers.offers[0];
  const policy = offer.reward_policy;
  assert(/^challenge_[0-9a-f]{32}$/.test(descriptor.challenge_id));
  assert.equal(descriptor.action_policy, renewal ? "subscription_renewal_v1" : "account-creation.standard.v1");
  assert.equal(descriptor.work_requirement.expected_hashes, String(renewal ? 2 ** 46 : 2 ** 44));
  assert(offer.offer_id.startsWith("hydrapool_regtest_") && descriptor.pool_offers.signature);
  assert.equal(offer.endpoint, endpoint);
  assert.equal(policy.selected_destination_basis_points, 9790);
  assert.equal(policy.pool_fee_basis_points, 0);
  assert.equal(policy.service_fee_basis_points, 210);
  assert(policy.service_destination === serviceAddress);
}

async function earn(page, config, renewal) {
  const { work, minerAddress, serviceAddress, deliver } = config;
  const action = renewal ? "subscription-renewal" : "account-creation";
  const redemption = origin + "/" + action + "/redeem";
  const challenge = origin + (renewal ? "/api/renewals" : "/account-creation/challenge");
  let maybeSocket;
  let stopped = false;
  await page.exposeFunction("simulatedStart", async (settings) => {
    assert(!maybeSocket);
    maybeSocket = await work(settings);
  });
  await page.exposeFunction("simulatedStop", () => {
    maybeSocket?.destroy();
    stopped = true;
  });
  try {
    await page.waitForURL(origin + "/reference/" + action + ".html");
    assert(await page.evaluate(() => window.readSimulation().simulated));
    const maybeFinishDrop = renewal ? await dropRenewalReply(page, redemption) : undefined;
    await page.locator("#payout-address").fill(minerAddress);
    const [reply] = await Promise.all([
      page.waitForResponse(challenge), page.locator("#connect-bitaxe").click(),
    ]);
    assert(reply.ok());
    const descriptor = await reply.json();
    checkOffer(descriptor, renewal, serviceAddress);
    const gate = page.locator("bwg-work-gate");
    const primary = gate.locator("[data-action=primary]");
    await primary.waitFor();
    const field = (name) => gate.locator("[data-field=" + name + "]").innerText();
    assert((await field("workers")).includes("601"));
    assert((await field("reward")).startsWith("97.90%"));
    assert((await field("service-fee")).startsWith("2.10% to " + serviceAddress + " "));
    assert.equal(await field("pool-fee"), "0.00%");
    assert.equal(await field("payout"), minerAddress);
    assert.equal(await field("work"), String(renewal ? 2 ** 46 : 2 ** 44));
    await primary.click();
    await gate.locator("[data-field=progress]").filter({ hasText: /^429 of / }).waitFor();
    assert(maybeSocket && !maybeSocket.destroyed);
    if (renewal) {
      const { data } = await api(page, "/api/subscription");
      assert.equal(data.receipts.length, 0);
      assert.equal(data.pending.actionReference, descriptor.action_reference);
    } else {
      assert.equal((await api(page, "/api/signup/email", { email: "blocked@journey.invalid" })).status, 403);
    }
    phase(action + " verified 429 expected hashes, requesting synthetic completion");
    const [request] = await Promise.all([
      page.waitForRequest(redemption), deliver(descriptor.challenge_id),
    ]);
    if (renewal) {
      await gate.locator("[data-field=outcome]").filter({ hasText: "Account renewed through" }).waitFor();
      await maybeFinishDrop();
      await page.waitForFunction(() => window.readSimulation().closed);
    } else {
      await page.waitForURL((url) => url.origin === origin && url.pathname === "/signup" &&
        url.searchParams.get("actionReference") === descriptor.action_reference);
    }
    assert(stopped);
    const replay = await api(page, redemption, request.postDataJSON());
    assert.equal(replay.status, 401);
    return descriptor.action_reference;
  } finally {
    maybeSocket?.destroy();
  }
}

export async function enroll(page, config, email) {
  phase("Starting anonymous signup");
  const opened = await page.goto(origin + "/reference/account-creation.html");
  assert(opened.ok());
  const reference = await earn(page, config, false);
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Send verification code" }).click();
  await page.getByLabel("Verification code").waitFor();
  assert.equal((await api(page, "/api/signup/email", { email: "other@journey.invalid" })).status, config.otherRecipientStatus ?? 409);
  const code = await config.mailbox(email);
  assert(/^\d{8}$/.test(code), "Verification code unavailable");
  await page.getByLabel("Verification code").fill(code);
  await page.getByRole("button", { name: "Verify email" }).click();
  await page.getByRole("button", { name: "Create passkey" }).click();
  await page.getByText("Your fleet", { exact: true }).waitFor();
  assert.equal((await api(page, "/api/signup/challenge", { actionReference: reference })).status, 403);
  await page.getByText("Sign out", { exact: true }).click();
  await page.getByRole("button", { name: "Sign in with a passkey" }).click();
  await page.getByText("Your fleet", { exact: true }).waitFor();
  const session = await api(page, "/api/session");
  assert(session.data.email === email && session.data.state === "signed-in");
  assert.equal((await api(page, "/api/fleet")).data.devices.length, 0);
}

const ids = (fleet) => fleet.devices.map((d) => d.id).sort();

async function checkAccount(page, expected, receiptCount) {
  const { data, status } = await api(page, "/api/account/export", {});
  assert.equal(status, 200);
  assert.equal(data.format, "bitaxe-account-v1");
  assert.deepEqual(ids(data), expected);
  assert.equal(data.subscription.receipts.length, receiptCount);
  assert.deepEqual([...new Set(data.history.map((row) => row.device))].sort(), expected);
  assert.equal(data.passkeys.length, 1);
}

async function denyClaim(page, proof, wrongDevice) {
  const { data: { host, nonce } } = await api(page, "/api/pair/challenge", {});
  assert.equal(host, hostname);
  const { publicKey } = proof(0, nonce);
  const { signature } = proof(wrongDevice ? 1 : 0, nonce);
  const result = await api(page, "/api/pair", { nonce, publicKey, signature, label: "Wrong owner" });
  assert.equal(result.status, wrongDevice ? 403 : 409);
}

/** Complete one local owner journey, then use a distinct signup and login to check isolation. */
export async function journey(config) {
  assert.equal(config.origin, origin);
  const owner = await accountPage(config);
  let maybePeer;
  try {
    await enroll(owner, config, "owner@journey.invalid");
    const before = (await api(owner, "/api/subscription")).data;
    assert(before.status === "active" && before.receipts.length === 0);
    const paired = await pairFleet(owner, phase);
    const devices = ids((await api(owner, "/api/fleet")).data);
    assert.equal(new Set(devices).size, 2);
    await denyClaim(owner, paired.proof, true);
    phase("Renewing the same account after a passkey check");
    await owner.getByRole("button", { name: "Renew account" }).click();
    const [gate] = await Promise.all([
      owner.context().waitForEvent("page"),
      owner.getByRole("link", { name: /Review terms in Gate/ }).click(),
    ]);
    const reference = await earn(gate, config, true);
    await gate.close();
    const after = (await api(owner, "/api/subscription")).data;
    assert.equal(after.receipts.length, 1);
    const [receipt] = after.receipts;
    assert.equal(receipt.actionReference, reference);
    assert.equal(receipt.previousExpiresAt, before.expiresAt);
    assert.equal(after.expiresAt, Math.max(before.expiresAt, receipt.acceptedAt) + month);
    await paired.refresh(2);
    if (config.checkExport) await checkAccount(owner, devices, 1);
    const peer = await accountPage(config);
    maybePeer = peer;
    await enroll(peer, config, "peer@journey.invalid");
    await denyClaim(peer, paired.proof, false);
    assert.equal((await api(peer, "/api/fleet")).data.devices.length, 0);
    assert.equal((await api(peer, "/api/subscription")).data.receipts.length, 0);
    const emptyCsv = await peer.evaluate(async (device) => {
      const res = await fetch("/api/export?period=24h&device=" + encodeURIComponent(device));
      return res.ok && res.headers.get("content-type")?.startsWith("text/csv") &&
        (await res.text()).trim().split("\n").length === 1;
    }, devices[0]);
    assert(emptyCsv, "Peer could export another owner’s samples");
    if (config.checkExport) await checkAccount(peer, [], 0);
    await paired.refresh(3);
    const fleet = (await api(owner, "/api/fleet")).data;
    assert.deepEqual(ids(fleet), devices);
    assert.equal(fleet.subscription.expiresAt, after.expiresAt);
    assert.deepEqual(fleet.subscription.receipts, after.receipts);
    console.log(JSON.stringify({
      network: "regtest", simulated: true, verifiedPerAction: 429, syntheticThresholds: 3,
      passkeyLogins: 2, paired: 2, wss: true, scopedCsv: true, accountExport: config.checkExport,
      wrongDeviceDenied: true, crossOwnerDenied: true, replaysDenied: 3, responseDropped: true,
      receipts: 1, daysAdded: 30,
    }));
  } finally {
    if (maybePeer) await maybePeer.context().close();
    await owner.context().close();
  }
}
