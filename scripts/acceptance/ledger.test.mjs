import assert from "node:assert/strict";
import { test } from "node:test";
import { m4Action } from "../preflight/m4.mjs";
import { reconcile } from "./ledger.mjs";

function evidence(action) {
  const spec = m4Action(action);
  const stats = {
    ...spec,
    accepted: spec.shares,
    expectedHashes: spec.shareWork * spec.shares,
    terminal: "complete",
    sessions: 1,
    rejected: 0,
  };
  const events = Array.from({ length: spec.shares }, (_, i) => "event" + i + "|one|fp" + i).join("\n");
  const rows = { authority: events, adapter: events, issued: "pass", spending: "pass|ref" };
  const query = (role, sql) => {
    if (role === "relying") return rows.spending;
    if (sql.includes("SELECT pass_id")) return rows.issued;
    return rows[role];
  };
  const store = { db: { query: () => ({ all: () => [{ ref: "ref" }] }) } };
  return { stats, rows, verify: () => reconcile(action, stats, query, store) };
}

for (const action of ["signup", "renewal"]) {
  test(action + " requires a complete final share and matched stores", () => {
    const { verify } = evidence(action);
    const result = verify();
    assert.equal(result.outcomes, 1);
    assert.equal(result.shares, action === "signup" ? 8 : 32);
  });
  for (const [cause, change] of Object.entries({
    "partial total": ({ stats }) => stats.expectedHashes--,
    "incomplete drain": ({ stats }) => {
      stats.terminal = "stopped";
    },
    "reordered or missing identity": ({ rows }) => {
      rows.adapter = rows.adapter.slice(1);
    },
    "second session": ({ rows }) => {
      rows.adapter = rows.authority = rows.adapter.replace("one", "two");
    },
    "duplicate work": ({ rows }) => {
      rows.adapter = rows.authority = rows.adapter.replace("fp0", "fp1");
    },
    "foreign pass": ({ rows }) => {
      rows.issued = "wrong";
    },
    "other action": ({ rows }) => {
      rows.spending = "pass|other";
    },
    "repeated outcome": ({ rows }) => {
      rows.spending += "\npass|ref";
    },
  })) {
    test(action + " rejects " + cause, () => {
      const fixture = evidence(action);
      change(fixture);
      assert.throws(fixture.verify);
    });
  }
}
