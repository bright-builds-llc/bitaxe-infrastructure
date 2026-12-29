import { createServer } from "node:tls";
import { connect } from "node:net";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { start } from "../../../../bitaxe-worker-management/src/server";
import { digest, randomId } from "../../../../bitaxe-worker-management/src/store";
import { grantTrial } from "../../../../bitaxe-worker-management/src/terms";
import { fleet } from "../../../../bitaxe-worker-management/src/fleet";
import { Kind, encode, decode } from "../../../../bitaxe-worker-management/src/protocol";
import { recoveryScenario, testClock } from "./recovery.mjs";
import { sample } from "../../../../bitaxe-worker-management/test/helpers";

export async function localFleet(origin, grantSecret, reference, recovery = false) {
  const clock = testClock(recovery);
  const launch = (port) =>
    start(
      {
        dbPath: recovery ? process.env.M3_TMP + "/fleet.sqlite" : ":memory:",
        now: clock.now,
        grantSecret,
        origin,
        maybeRenewalOrigin: reference,
        maybeEnforceSubscriptions: true,
      },
      "127.0.0.1",
      port,
    );
  let svc = launch(0);
  const { store, server } = svc;
  const servicePort = server.port;
  const cert = readFileSync(process.env.M3_TMP + "/cert");
  const gateway = createServer({ cert, key: readFileSync(process.env.M3_TMP + "/key") }, (socket) => {
    const upstream = connect(servicePort, "127.0.0.1");
    socket.on("error", () => upstream.destroy());
    socket.on("close", () => upstream.destroy());
    upstream.on("error", () => socket.destroy());
    socket.pipe(upstream).pipe(socket);
  });
  await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  const token = randomId();
  const owner = randomId();
  const peer = randomId();
  for (const id of [owner, peer]) {
    store.db.run("INSERT INTO accounts(id,email,credential,hourly) VALUES(?,?,?,1)", [
      id,
      id + "@example.invalid",
      id,
    ]);
    grantTrial(store, id);
  }
  store.db.run("INSERT INTO sessions(digest,account,expires,fresh_until) VALUES(?,?,?,?)", [
    digest(token),
    owner,
    Date.now() + 600000,
    Date.now() + 300000,
  ]);
  // Older pinned management stores the primary passkey on the account. The current
  // schema also requires an owned key binding for each synthetic recovery session.
  if (store.db.query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='passkeys'").get()) {
    for (const id of [owner, peer]) {
      const passkey = randomId();
      store.db.run(
        "INSERT INTO passkeys(id,owner,credential,public_key,counter,name) VALUES(?,?,?,?,0,'Example')",
        [passkey, id, randomId(), randomId()],
      );
      if (id === owner) {
        store.db.run("INSERT INTO session_keys(digest,passkey) VALUES(?,?)", [digest(token), passkey]);
      }
    }
  }
  async function post(path, body) {
    const res = await fetch(new URL("/api/" + path, server.url), {
      method: "POST",
      body: JSON.stringify(body),
      redirect: "error",
      headers: { Origin: origin, Cookie: "__Host-fleet=" + token, "Content-Type": "application/json" },
    });
    assert(res.ok, path + " failed " + res.status);
    return res.json();
  }

  const active = new Set();
  async function reporter(model) {
    const { nonce, host } = await post("pair/challenge", {});
    const keys = generateKeyPairSync("ed25519");
    const publicKey = keys.publicKey.export({ format: "jwk" }).x;
    const proof = (purpose, n) =>
      sign(null, Buffer.from(["bitaxe-" + purpose + "-v1", host, n].join("\n")), keys.privateKey).toString(
        "base64url",
      );
    await post("pair", { label: "Simulated " + model, publicKey, nonce, signature: proof("pair", nonce) });
    let ws, maybeTimer, sequence;
    const send = () =>
      ws.send(
        encode({
          type: Kind.Telemetry,
          ...sample,
          sequence: ++sequence,
          model,
          mining: active.has(model),
        }),
      );
    const open = async () => {
      sequence = 0;
      ws = new WebSocket("wss://127.0.0.1:" + gateway.address().port + "/api/relay", {
        tls: { ca: cert },
      });
      ws.binaryType = "arraybuffer";
      await new Promise((resolve, reject) => {
        ws.onerror = () => reject(new Error("Reporter failed"));
        ws.onmessage = (event) => {
          const frame = decode(new Uint8Array(event.data));
          if (frame.type === Kind.Challenge) {
            ws.send(encode({ type: Kind.Auth, publicKey, signature: proof("relay", frame.nonce) }));
          } else if (frame.type === Kind.Ready) resolve();
          else reject(new Error("Expected ready"));
        };
      });
      send();
      if (!recovery) maybeTimer = setInterval(send, 10000);
    };
    await open();
    return {
      model,
      send,
      connect: open,
      close() {
        clearInterval(maybeTimer);
        ws.close();
      },
    };
  }
  const reporters = [await reporter("601"), await reporter("205")];
  const shutdown = () => {
    reporters.forEach((r) => r.close());
    gateway.close();
    svc.close();
  };
  if (recovery) {
    const scenario = await recoveryScenario({
      app: () => svc,
      reporters,
      owner,
      peer,
      clock,
      async restart() {
        svc.close();
        svc = launch(servicePort);
      },
    });
    return {
      token,
      port: servicePort,
      active,
      ...scenario,
      stop() {
        scenario.stop();
        shutdown();
      },
    };
  }
  const last = new Map();
  const activeReadings = new Map();
  let largestGap = 0;
  const monitor = setInterval(() => {
    for (const { seen, sample: reading } of fleet(store, owner, false).devices) {
      if (!reading || last.get(reading.model) === seen) continue;
      largestGap = Math.max(largestGap, seen - (last.get(reading.model) ?? seen));
      last.set(reading.model, seen);
      if (reading.mining) activeReadings.set(reading.model, (activeReadings.get(reading.model) ?? 0) + 1);
    }
  }, 250);
  async function observe(predicate) {
    for (let i = 0; i < 130; i++) {
      if (predicate()) return;
      await Bun.sleep(100);
    }
    assert.fail("Timed out waiting for the simulated fleet during interruption");
  }
  function check() {
    const devices = fleet(store, owner, false).devices;
    assert.equal(devices.length, 2);
    assert.equal(fleet(store, peer, false).devices.length, 0);
    const sequences = devices.map((d) => {
      assert(d.seen > Date.now() - 15000 && d.sample.sequence >= 3);
      return d.sample.sequence;
    });
    assert(largestGap < 45000 && last.size === 2);
    for (const model of ["601", "205"]) assert(activeReadings.get(model) >= 2);
    console.log("Longest telemetry gap (ms)", largestGap, "active readings", ...activeReadings.values());
    console.log("Two authenticated reporters fresh, sample sequences", ...sequences);
  }
  return {
    token,
    port: server.port,
    active,
    check,
    beforeInterruption: () => observe(() => activeReadings.has("601")),
    async checkInterruption() {
      const view = () => fleet(store, owner, false);
      await observe(() => view().devices.every((d) => d.sample && !d.sample.mining));
      const { devices, subscription } = view();
      assert.equal(devices.length, 2);
      assert(devices.every((d) => d.state === "Online" && d.seen > Date.now() - 15000 && d.sample.sequence >= 2));
      assert(activeReadings.has("601") && !activeReadings.has("205"));
      assert.equal(subscription.receipts.length, 0);
      assert.equal(fleet(store, peer, false).devices.length, 0);
      console.log("Both simulated reporters online and idle after Gate interruption.");
    },
    stop() {
      clearInterval(monitor);
      shutdown();
    },
  };
}
