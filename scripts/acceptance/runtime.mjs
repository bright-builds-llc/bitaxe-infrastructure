// The work-only runtime never opens a host port, reads pilot databases or selects a CPU pool.
import assert from "node:assert/strict";
import { createHash, randomBytes, createPrivateKey, createPublicKey } from "node:crypto";
import { readFileSync, realpathSync, existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { RequestError } from "../../../bitaxe-worker-management/src/store";
import { startTrial } from "../../../bitaxe-worker-management/src/trial";
import { listenM4 } from "../preflight/m4.mjs";
import { reconcile } from "./ledger.mjs";
import { privateCluster, startGate, unusedPort, url } from "./gate.mjs";
import { bridge } from "./routes.mjs";
import { startFront } from "./front.mjs";

export function isolated(tmp) {
  assert(process.platform === "linux" && process.getuid() !== 0);
  assert(/^\/tmp\/fleet-m3\.[A-Za-z0-9]{8}$/.test(tmp) && realpathSync(tmp) === tmp);
  assert.deepEqual(Object.keys(networkInterfaces()), ["lo"]);
  assert.equal(readFileSync("/run/bwg-chain", "utf8").trim(), "regtest");
  assert(!existsSync("/var/run/docker.sock"));
  assert(
    readFileSync("/proc/self/mountinfo", "utf8")
      .split("\n")
      .some((line) => line.split(" ")[4] === "/tmp" && line.includes(" - tmpfs ")),
  );
}

export function signer(seed) {
  assert(/^[a-zA-Z0-9_-]{43}$/.test(seed));
  const key = createPrivateKey({
    format: "der",
    type: "pkcs8",
    key: Buffer.concat([
      Buffer.from("302e020100300506032b657004220420", "hex"),
      Buffer.from(seed, "base64url"),
    ]),
  });
  const { x } = createPublicKey(key).export({ format: "jwk" });
  return { kid: "isolated-regtest-only", x };
}

export async function disposable(tmp, recipient) {
  isolated(tmp);
  const reference = await unusedPort();
  const trial = startTrial({ directory: tmp + "/account", recipient, renewalOrigin: url(reference) });
  return { trial, reference };
}

export async function release(cleanup) {
  const errors = [];
  while (cleanup.length) {
    try {
      await cleanup.pop()();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, "Trial cleanup incomplete");
}

// The software-only rehearsal also uses this narrow handoff with disposable keys.
export async function publishAction(options) {
  const { trial, action, sockets, cleanup, minerAddress, serviceAddress } = options;
  assert.equal(trial.phase(), action);
  const gate = await startGate(options);
  const front = await startFront({
    gate: gate.front,
    management: trial.server.port,
    phase: trial.phase,
    minerAddress,
    serviceAddress,
  });
  cleanup.push(front.close);
  cleanup.push(await bridge(sockets, "browser", front.port));
  cleanup.push(await bridge(sockets, "worker", gate.proxy));
  return gate;
}

/** Start exactly one hardware-difficulty phase against a new database set. */
export async function hardAction(settings) {
  const { tmp, trial, reference, page, leaseSeed, minerAddress, serviceAddress, sockets } = settings;
  isolated(tmp);
  const action = trial.phase();
  const { db, query } = privateCluster(tmp)(action);
  const password = randomBytes(32).toString("hex");
  const verifier = await listenM4({ action, minerAddress, serviceAddress, password });
  const cleanup = [() => verifier.close()];
  try {
    const gate = await publishAction({
      tmp,
      trial,
      reference,
      page,
      leaseSeed,
      minerAddress,
      serviceAddress,
      sockets,
      action,
      verifier,
      cleanup,
      db,
      password,
    });
    return {
      verifier,
      query,
      children: gate.children,
      close: () => release(cleanup),
      confirm: () => reconcile(action, verifier.stats, query, trial.store),
    };
  } catch (error) {
    await release(cleanup);
    throw error;
  }
}

/** Caller must verify the private archive and confirm cooldown before advancing phases. */
export async function prepareWindow({ tmp, page, leaseSeed, minerAddress, serviceAddress, recipient }) {
  isolated(tmp);
  assert(!existsSync("/usr/local/bin/regtest-threshold"), "Refuse software image");
  const raw = readFileSync(".codex/preflight/trust/trust.json");
  assert.equal(
    createHash("sha256").update(raw).digest("hex"),
    "2253cbe47e67236471386ce6204cbff6f2ae15e43799f93c8fb14d892e2c030a",
  );
  const trust = JSON.parse(raw);
  const expected = signer(leaseSeed);
  assert.equal(trust.workLeaseAuthority.issuer, "isolated-regtest");
  assert.deepEqual(
    trust.workLeaseAuthority.keys.map(({ kid, x }) => ({ kid, x })),
    [expected],
  );
  const { trial, reference } = await disposable(tmp, recipient);
  const start = () =>
    hardAction({
      tmp,
      trial,
      reference,
      page,
      leaseSeed,
      minerAddress,
      serviceAddress,
      sockets: "/run/bitaxe-m4",
    });
  let current;
  try {
    current = await start();
  } catch (error) {
    trial.close();
    throw error;
  }
  return {
    verificationCode: trial.verificationCode,
    stopStarts: trial.stopStarts,
    status: () => ({
      phase: trial.phase(),
      ...current.verifier.stats,
      healthy: current.children.every((child) => child.exitCode === null),
    }),
    confirm: () => current.confirm(),
    async renew({ restored }) {
      assert.equal(restored, true);
      assert.equal(trial.phase(), "signup");
      current.confirm();
      // A missing backup is recoverable in the original enrollment session.
      try {
        trial.enableRenewal();
      } catch (error) {
        if (trial.phase() === "signup" && error instanceof RequestError && error.status === 409) return false;
        throw error;
      }
      await current.close();
      current = await start();
      return true;
    },
    async close() {
      trial.stopStarts();
      try {
        await current.close();
      } finally {
        trial.close();
      }
    },
  };
}
