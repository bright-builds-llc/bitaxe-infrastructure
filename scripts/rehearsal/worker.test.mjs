import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPayout, payoutScript, share } from "./worker.mjs";

const miner = "0014" + "00".repeat(20);
const service = "0014" + "0842108421".repeat(4);
function output(amount, script) {
  const data = Buffer.alloc(9);
  data.writeBigUInt64LE(amount);
  data[8] = script.length / 2;
  return data.toString("hex") + script;
}
function fixture(minerScript, serviceScript, fee) {
  const reward = 5000001047n;
  return Buffer.from(
    "0200000001" +
      "00".repeat(32) +
      "ffffffff020000ffffffff05" +
      output(reward - fee, minerScript) +
      output(fee, serviceScript) +
      output(0n, "6a24aa21a9ed" + "00".repeat(32)) +
      output(0n, "6a00") +
      output(0n, "6a20" + "00".repeat(32)) +
      "00000000",
    "hex",
  );
}
test("accepts a checksum-valid regtest witness program only", () => {
  const addr = "bcrt1q" + "p".repeat(32) + "mlndth";
  assert.equal(payoutScript(addr), service);
  assert.throws(() => payoutScript("bc" + addr.slice(4)));
  assert.throws(() => payoutScript(addr.slice(0, -1) + "a"));
});
test("the exact solo split includes a fractional transaction fee", () => {
  const tx = fixture(miner, service, 105000021n);
  assert.doesNotThrow(() => checkPayout(tx, miner, service));
});
test("refuses a one-satoshi change before a share can be submitted", () => {
  const tx = fixture(miner, service, 105000022n);
  assert.throws(() => checkPayout(tx, miner, service), /service share mismatch/);
});
test("rejects reversed recipients", () => {
  const tx = fixture(service, miner, 105000021n);
  assert.throws(() => checkPayout(tx, miner, service), /recipient mismatch/);
});
test("requires scaled targets and the regtest network bits", () => {
  const job = ["job", "00".repeat(32), "", "", [], "20000000", "207fffff", "65000000", true];
  const tx = fixture(miner, service, 105000021n);
  assert.match(share(job, tx, 1e-10), /^[0-9a-f]{8}$/);
  assert.throws(() => share(job, tx, 1));
  job[6] = "1d00ffff";
  assert.throws(() => share(job, tx, 1e-10));
});
