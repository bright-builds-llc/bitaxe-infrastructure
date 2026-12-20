import { test } from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { createInterface } from "node:readline";
import { checkPayout } from "../rehearsal/worker.mjs";
import { fixtureConfig, listen } from "./pool-gated.mjs";

const env = {
  BWG_SPLIT_NETWORK: "regtest",
  MINER_SCRIPT: "0014" + "ab".repeat(20),
  SERVICE_SCRIPT: "0014" + "cd".repeat(20),
};
const mount = "7 6 0:17 /chain /run/bwg-chain ro,relatime - tmpfs tmpfs rw";
test("requires regtest and a read-only marker with distinct scripts", () => {
  assert.throws(() => fixtureConfig(env, "mainnet", mount));
  assert.throws(() => fixtureConfig({ ...env, BWG_SPLIT_NETWORK: "mainnet" }, "regtest", mount));
  assert.throws(() => fixtureConfig(env, "regtest", mount.replace(" ro,", " rw,")));
  assert.throws(() =>
    fixtureConfig({ ...env, SERVICE_SCRIPT: env.MINER_SCRIPT }, "regtest", mount),
  );
  assert.throws(() => fixtureConfig({ ...env, MINER_SCRIPT: "0014" }, "regtest", mount));
});

test("one loopback notify passes the script and amount check but earns no credit", async () => {
  // Arrange
  const backend = await listen(fixtureConfig(env, "regtest\n", mount));
  const client = connect(backend.port, "127.0.0.1");
  const reader = createInterface({ input: client })[Symbol.asyncIterator]();
  const read = async () => JSON.parse((await reader.next()).value);
  const send = (id, method, params) => client.write(JSON.stringify({ id, method, params }) + "\n");
  try {
    // Act
    send(1, "mining.configure", [["version-rolling"], {}]);
    send(2, "mining.subscribe", ["test"]);
    send(3, "mining.authorize", ["test", "x"]);
    const configured = await read(),
      sub = await read(),
      auth = await read(),
      diff = await read(),
      work = await read();
    const job = work.params;
    const coinbase = Buffer.from(
      job[2] + sub.result[1] + "00".repeat(sub.result[2]) + job[3],
      "hex",
    );
    send(4, "mining.submit", ["test", job[0], "00".repeat(8), job[7], "00000000"]);
    const refusal = await read();

    // Assert
    assert.equal(configured.result["version-rolling.mask"], "1fffe000");
    assert.equal(auth.result, true);
    assert.deepEqual(diff.params, [4096]);
    assert.equal(job[1], "00".repeat(32));
    assert.equal(job[6], "17010000");
    checkPayout(coinbase, env.MINER_SCRIPT, env.SERVICE_SCRIPT);
    assert.equal(refusal.result, false);
    assert.equal(refusal.error[0], 23);
  } finally {
    client.destroy();
    backend.close();
  }
});
