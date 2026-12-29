// Local console only. Issuer material and the mailbox never traverse stdout or SSM.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { disposable, hardAction, isolated, prepareWindow } from "./runtime.mjs";

const tmp = process.env.M3_TMP;
isolated(tmp);
const page = await Bun.file(".codex/preflight/page.json").json();

async function check() {
  assert(!existsSync("/run/owner") && !existsSync("/run/bitaxe-m4"));
  const config = {
    tmp,
    page,
    leaseSeed: randomBytes(32).toString("base64url"),
    minerAddress: "bcrt1q" + "z".repeat(32) + "gyzy8e",
    serviceAddress: "bcrt1q" + "p".repeat(32) + "mlndth",
    recipient: "owner@journey.invalid",
  };
  await assert.rejects(prepareWindow(config), assert.AssertionError);
  const { trial, reference } = await disposable(tmp, config.recipient);
  try {
    const active = await hardAction({ ...config, trial, reference, sockets: tmp });
    try {
      assert.equal(active.verifier.stats.difficulty, 512);
      assert.equal(active.verifier.stats.sessions, 0);
      assert(statSync(tmp + "/worker.sock").isSocket());
      assert(statSync(tmp + "/browser.sock").isSocket());
      assert.throws(() => trial.enableRenewal());
      assert.throws(() => active.confirm());
    } finally {
      await active.close();
    }
  } finally {
    trial.close();
  }
  assert(!existsSync(tmp + "/worker.sock") && !existsSync(tmp + "/browser.sock"));
  console.log(
    "Operator image passed. Untrusted signer refused. Private services stopped with zero sessions.",
  );
}

async function supervised() {
  const input = "/run/owner/window.json";
  const inbox = "/run/mail/verification";
  assert(process.stdin.isTTY && statSync(input).isFile() && (statSync(input).mode & 0o077) === 0);
  assert(!existsSync(inbox));
  const { leaseSeed, recipient, minerAddress, serviceAddress } = JSON.parse(readFileSync(input, "utf8"));
  const session = await prepareWindow({ tmp, page, leaseSeed, recipient, minerAddress, serviceAddress });
  const consoleInput = createInterface({ input: process.stdin, terminal: false });
  try {
    console.log("Signup ready. Commands: status, mailbox, confirm, restored-renew, drain, close");
    for await (const command of consoleInput) {
      if (command === "close") break;
      if (command === "status") console.log(JSON.stringify(session.status()));
      else if (command === "drain") session.stopStarts();
      else if (command === "mailbox") {
        try {
          writeFileSync(inbox, session.verificationCode(), { flag: "wx", mode: 0o600 });
          console.log("Private mailbox ready.");
        } catch {
          console.log("Mailbox unavailable or already delivered.");
        }
      } else if (command === "confirm") {
        try {
          console.log(JSON.stringify(session.confirm()));
        } catch {
          console.log("Unconfirmed. Reconcile the original action.");
        }
      } else if (command === "restored-renew") {
        // A premature acknowledgement must never discard the current receiver.
        try {
          session.confirm();
        } catch {
          console.log("Signup not reconciled. Renewal refused.");
          continue;
        }
        const ready = await session.renew({ restored: true });
        console.log(ready ? "Renewal ready." : "Sign in with the backup before switching.");
      } else console.log("Unknown command refused.");
    }
  } finally {
    consoleInput.close();
    await session.close();
  }
}

try {
  if (process.argv[2] === "check") await check();
  else {
    assert.equal(process.argv[2], "supervised");
    await supervised();
  }
} catch {
  console.error("Trial stopped. Keep ingress closed and review the private session.");
  process.exitCode = 1;
}
