// Start empty. Only signed Gate callbacks and browser ceremonies create account records.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { start } from "../../../../bitaxe-worker-management/src/server";

export function journeyFleet(origin, grantSecret, reference) {
  const mailbox = new Set();
  let attempts = 0;
  const svc = start(
    { dbPath: ":memory:", now: Date.now, origin, grantSecret, maybeRenewalOrigin: reference, maybeEnforceSubscriptions: true },
    "127.0.0.1",
    0,
    {
      attempts: 1,
      async send({ recipient, body, subject }) {
        if (subject !== "Verify your Bitaxe account") return;
        attempts++;
        assert(/^(owner|peer)@journey\.invalid$/.test(recipient));
        const maybeCode = body.match(/\b(\d{8})\b/);
        assert(maybeCode);
        assert(!mailbox.has(recipient));
        mailbox.add(recipient);
        writeFileSync(process.env.M3_TMP + "/" + recipient, maybeCode[1], { flag: "wx", mode: 0o600 });
      },
    },
  );
  const count = (table) => svc.store.db.query("SELECT count(*) n FROM " + table).get().n;
  return {
    port: svc.server.port,
    beforeDelivery(index) {
      const owners = Number(index > 0);
      assert.equal(count("accounts"), owners);
      assert.equal(count("grants"), owners);
      assert.equal(mailbox.size, owners);
      assert.equal(attempts, owners);
      assert.equal(count("devices"), 2 * owners);
      assert.equal(count("renewal_receipts"), Number(index === 2));
      if (!index) assert.equal(count("outbox"), 0);
    },
    check() {
      assert.equal(count("accounts"), 2);
      assert.equal(count("grants WHERE consumed=1"), 2);
      assert.equal(mailbox.size, 2);
      assert.equal(attempts, 2);
      assert.equal(count("devices"), 2);
      assert.equal(count("renewal_receipts"), 1);
    },
    stop: () => svc.close(),
  };
}
