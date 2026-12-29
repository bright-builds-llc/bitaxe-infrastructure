// Loopback-only fault injector for the disposable renewal rehearsal.
import { ordinaryControl } from "./independence.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { checkOffline, fleet } from "../../../../bitaxe-worker-management/src/fleet";
import { subscription } from "../../../../bitaxe-worker-management/src/subscription";
import { day, equal } from "../../../../bitaxe-worker-management/src/store";

export function testClock(recovery) {
  let offset = recovery ? -38 * day : 0;
  return {
    now: () => Date.now() + offset,
    advance(ms) {
      assert(recovery && ms > 0);
      offset += ms;
    },
  };
}

async function until(test, what) {
  for (let i = 0; i < 250; i++) {
    if (test()) return;
    await delay(40);
  }
  assert.fail(what);
}

// Only the candidate guest includes both the migrated store and a separate, read-only
// predecessor. The local M3 runner continues to use the current receiver on retry.
async function maybePredecessor(store) {
  if (process.env.M4_SANDBOX !== "isolated" || process.argv[2] !== "--restore") return;
  if (!store.db.query("SELECT 1 FROM sqlite_schema WHERE name='session_keys'").get()) return;
  const module = "/opt/drill/bitaxe-worker-management/src/subscription.ts";
  assert.equal(
    createHash("sha256").update(readFileSync(module)).digest("hex"),
    "321a8aeb61a036daafbe4b1dada80b18ab520f918caa441a314199235bde045c",
    "Unexpected predecessor receiver",
  );
  const { applyRenewal } = await import(module);
  assert.equal(typeof applyRenewal, "function");
  return applyRenewal;
}

/** Fail the first delivery before application, and lose the second term's reply after commit. */
async function callbackProxy(app, restart, owner) {
  const maybeApply = await maybePredecessor(app().store);
  const attempts = new Map();
  const errors = [];
  const proxy = createServer(async (request, response) => {
    try {
      assert.equal(request.url, "/api/internal/renewals");
      assert.equal(request.method, "POST");
      let body = "";
      for await (const data of request) body += data;
      const ref = request.headers["idempotency-key"];
      assert(ref && JSON.parse(body).actionReference === ref);
      assert(equal(request.headers.authorization ?? "", "Bearer " + app().store.settings.grantSecret));
      const prior = attempts.get(ref);
      const receipts = () => subscription(app().store, owner).receipts.length;
      if (!prior) {
        attempts.set(ref, { body, count: 1 });
        if (attempts.size === 1) {
          assert.equal(receipts(), 0);
          await restart();
          assert.equal(receipts(), 0);
          response.writeHead(503).end();
          return;
        }
      } else {
        assert(prior.body === body, "retry changed the frozen delivery");
        prior.count++;
        if (maybeApply && prior.count === 2 && attempts.size === 1) {
          assert.equal(receipts(), 0);
          assert(maybeApply(app().store, JSON.parse(body), ref).accepted);
          assert.equal(receipts(), 1);
          prior.receipt = subscription(app().store, owner).receipts[0];
          response.destroy();
          return;
        }
      }
      const result = await fetch(new URL(request.url, app().server.url), {
        method: "POST",
        headers: {
          authorization: request.headers.authorization,
          "content-type": "application/json",
          "idempotency-key": ref,
        },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(3000),
      });
      assert(result.ok && (await result.json()).accepted);
      assert.equal(receipts(), attempts.size);
      if (prior?.receipt) {
        const current = subscription(app().store, owner).receipts.find((item) => item.actionReference === ref);
        assert.deepEqual(current, prior.receipt);
        console.log("Predecessor applied pending callback. Candidate acknowledged the identical receipt.");
      }
      if (!prior) {
        assert.equal(attempts.size, 2);
        await restart();
        assert.equal(receipts(), 2);
        response.destroy();
        return;
      }
      response.writeHead(200, { "content-type": "application/json" }).end('{"accepted":true}');
    } catch (error) {
      errors.push(error);
      response.writeHead(500).end();
    }
  });
  await new Promise((resolve, reject) => {
    proxy.once("error", reject);
    proxy.listen(0, "127.0.0.1", resolve);
  });
  return {
    port: proxy.address().port,
    predecessor: Boolean(maybeApply),
    async verify() {
      await until(
        () => errors.length || [...attempts.values()].filter((a) => a.count > 1).length === 2,
        "both callbacks must be retried",
      );
      if (errors.length) throw errors[0];
      assert.deepEqual(
        [...attempts.values()].map((a) => a.count),
        [maybeApply ? 3 : 2, 2],
      );
    },
    close() {
      proxy.close();
      proxy.closeAllConnections();
    },
  };
}

export async function recoveryScenario({ app, restart, reporters, owner, peer, clock }) {
  const view = () => fleet(app().store, owner, false);
  const device = (model) => view().devices.find((d) => d.label === "Simulated " + model);
  const receiptCount = () => view().subscription.receipts.length;
  const [gamma, ultra] = reporters;
  const bothOnline = () => reporters.every((r) => device(r.model).state === "Online");
  const ids = view()
    .devices.map((d) => d.id)
    .sort();
  const readCounts = () => app().store.db.query("SELECT SUM(count) AS n FROM samples").get().n;
  const keyCount = () => app().store.db.query("SELECT COUNT(*) AS n FROM devices").get().n;
  await until(bothOnline, "initial telemetry missing");
  const initial = readCounts();
  assert(initial > 0);
  // Bring only the injected service clock to the present before real Gate issuance.
  clock.advance(38 * day);
  assert.equal(view().subscription.status, "lapsed");
  assert(view().subscription.paused);
  const proxy = await callbackProxy(
    app,
    async () => {
      for (const reporter of reporters) reporter.close();
      await restart();
      for (const reporter of reporters) await reporter.connect();
    },
    owner,
  );

  // Keep two ordinary clients on their original sockets across the version change.
  const maybePool = proxy.predecessor ? ordinaryControl() : undefined;
  async function interrupt() {
    // Reuse the original paired connections after the late renewal. Advance only
    // management's clock, leaving the Gate deadlines on real time.
    clock.advance(2000);
    for (const reporter of reporters) reporter.send();
    await until(bothOnline, "first renewal did not restore reporting");
    ultra.close();
    for (let i = 1; i <= 31; i++) {
      clock.advance(10_000);
      const previous = device("601").seen;
      gamma.send();
      await until(() => device("601").seen > previous, "peer telemetry stalled");
      assert.equal(device("601").state, "Online");
      checkOffline(app().store);
      if (i === 5 || i === 29) assert.equal(device("205").state, "Stale");
      if (i === 30) assert.equal(device("205").state, "Offline");
    }
    assert.equal(device("205").state, "Offline");
    assert.equal(receiptCount(), 1);
    console.log("Only simulated Ultra stale then offline during work. Peer fresh for 310 service seconds.");
  }

  return {
    callbackPort: proxy.port,
    stop() {
      proxy.close();
      maybePool?.close();
    },
    async work(board) {
      if (board === "205") {
        if (maybePool) {
          const prior = subscription(app().store, owner);
          assert.equal(prior.receipts.length, 1);
          await maybePool.second("across receiver rollback");
          const after = subscription(app().store, owner);
          assert.deepEqual(after.receipts, prior.receipts);
          assert.equal(after.expiresAt, prior.expiresAt);
        }
        return interrupt();
      }
      assert.equal(board, "601");
      for (const reporter of reporters) reporter.send();
    },
    async beforeDelivery(index) {
      if (index === 1) {
        if (maybePool) {
          const prior = view().subscription.expiresAt;
          await maybePool.ready();
          await maybePool.first();
          assert.equal(view().subscription.expiresAt, prior);
        }
        assert(view().subscription.paused);
        assert.equal(receiptCount(), 0);
        assert.equal(initial, readCounts(), "lapsed telemetry was stored");
        console.log("Lapsed account: dedicated work continued without new stored samples or service credit.");
      } else {
        assert.equal(index, 2);
        assert.equal(device("205").state, "Offline");
        await ultra.connect();
        await until(bothOnline, "reporter did not recover");
        const incidents = app().store.db.query("SELECT message FROM alerts ORDER BY at").all();
        assert.deepEqual(
          incidents.map((a) => a.message),
          ["Simulated 205 has been offline for 5 minutes", "Simulated 205 is back online"],
        );
        assert.equal(receiptCount(), 1);
      }
    },
    async check() {
      await proxy.verify();
      const previous = view().devices.map((d) => d.seen);
      clock.advance(2000);
      for (const reporter of reporters) reporter.send();
      await until(
        () => bothOnline() && view().devices.every((d, i) => d.seen > previous[i]),
        "paired reporters not restored after restart",
      );
      assert.equal(keyCount(), 2);
      assert.deepEqual(
        view()
          .devices.map((d) => d.id)
          .sort(),
        ids,
      );
      assert.equal(receiptCount(), 2);
      assert.equal(subscription(app().store, peer).receipts.length, 0);
      assert.equal(fleet(app().store, peer, false).devices.length, 0);
      const count = (sql) => app().store.db.query(sql).get().n;
      assert.equal(count("SELECT COUNT(*) n FROM renewal_intents WHERE state='applied'"), 2);
      assert.equal(
        count("SELECT COUNT(*) n FROM outbox JOIN service_notices USING(id) WHERE kind='receipt'"),
        2,
      );
      assert.equal(count("SELECT COUNT(*) n FROM outbox WHERE device IS NOT NULL"), 2);
      console.log(
        JSON.stringify({
          managementRestarts: 2, callbackAttempts: proxy.predecessor ? 5 : 4,
          predecessorApplied: proxy.predecessor, receipts: 2, offline: 1, recovered: 1,
        }),
      );
    },
  };
}
