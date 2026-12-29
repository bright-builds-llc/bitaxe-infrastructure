import assert from "node:assert/strict";
import { m4Action, verifyM4Report } from "../preflight/m4.mjs";

/** Read only the current action's records on the three private stores. */
export function readLedger(action, query, store) {
  const { budget, shareWork, policy } = m4Action(action);
  const work = query(
    "authority",
    `SELECT event_id,session_id,share_fingerprint
    FROM gate_authority.accepted_work_events e
    JOIN gate_authority.gate_pass_issuance_intents USING(challenge_id)
    WHERE disposition='credited' AND credited_work=${shareWork} AND work_requirement=${budget}
    ORDER BY event_id`,
  );
  const delivered = query(
    "adapter",
    `SELECT event_id,session_id,share_fingerprint
    FROM pool_adapter.accepted_work_outbox WHERE delivery_state='acknowledged' ORDER BY event_id`,
  );
  const issued = query(
    "authority",
    `SELECT pass_id FROM gate_authority.work_challenges
    JOIN gate_authority.gate_pass_issuance_intents USING(challenge_id)
    WHERE satisfied AND work_requirement=${budget} AND verified_progress>=work_requirement
    AND descriptor->>'action_policy'='${policy}'`,
  );
  const outcome = query(
    "relying",
    `SELECT p.pass_id,r.action_reference FROM relying_service.redemption_records r
    JOIN relying_service.pass_consumptions p USING(redemption_id)
    JOIN relying_service.protected_action_outcomes o USING(redemption_id)
    JOIN relying_service.action_execution_intents x USING(redemption_id)
    WHERE r.action_policy='${policy}' AND o.status='succeeded' AND x.status='completed'`,
  );
  const sql =
    action === "signup"
      ? "SELECT ref FROM grants WHERE consumed=1"
      : "SELECT ref FROM renewal_receipts WHERE expires=max(previous,accepted)+2592000000";
  const records = store.db.query(sql).all();
  return { work, delivered, issued, outcome, records };
}

/** Fail closed until both work stores, one spent pass and the original account action agree. */
export function reconcile(action, stats, query, store) {
  verifyM4Report(action, stats);
  const { shares, shareWork } = m4Action(action);
  const { work, delivered, issued, outcome, records } = readLedger(action, query, store);
  const rows = work.split("\n").map((row) => row.split("|"));
  assert(work === delivered && rows.length === shares, "Unmatched accepted work");
  assert(rows.every((row) => row.length === 3 && row.every(Boolean)));
  for (const i of [0, 2]) assert.equal(new Set(rows.map((row) => row[i])).size, shares);
  assert.equal(new Set(rows.map((row) => row[1])).size, 1);
  assert(
    issued && !issued.includes("\n") && records.length === 1 && issued + "|" + records[0].ref === outcome,
    "Missing or conflicting callback",
  );
  return { action, shares, expectedHashes: shares * shareWork, outcomes: 1 };
}
