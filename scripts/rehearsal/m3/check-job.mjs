// Validate actual encrypted jobs. Never attempt a hardware-difficulty submission in software.
import assert from "node:assert/strict";
import { connect } from "node:tls";
import { createInterface } from "node:readline";
import { hostname, endpoint, payoutScript, checkPayout } from "../worker.mjs";
import { softwareShare } from "../../preflight/pool-earned-software.mjs";

export async function checkJob(settings, { port, cert, difficultyTarget, minerAddress, serviceAddress }) {
  const renewed = difficultyTarget === 1e-7;
  assert.equal(settings.endpoint, endpoint);
  const socket = connect({
    host: "127.0.0.1",
    servername: hostname,
    port,
    ca: cert,
    minVersion: "TLSv1.2",
  });
  socket.setTimeout(50000, () => socket.destroy());
  const send = (id, method, params) => socket.write(JSON.stringify({ id, method, params }) + "\n");
  socket.once("secureConnect", () => send(1, "mining.subscribe", ["isolated-software/1"]));
  let sub,
    auth,
    difficulty,
    job,
    sent = false;
  for await (const line of createInterface({ input: socket })) {
    const msg = JSON.parse(line);
    if (msg.id === 1) {
      sub = msg.result;
      assert(sub);
      send(2, "mining.authorize", [settings.username, settings.password]);
    }
    if (msg.id === 2) auth = msg.result;
    if (msg.method === "mining.set_difficulty") difficulty = msg.params[0];
    if (msg.method === "mining.notify") job = msg.params;
    if (msg.id === 3) {
      assert.equal(msg.result, renewed);
      return socket;
    }
    if (!auth || !job || !difficulty || sent) continue;
    assert.equal(job[1], "00".repeat(32));
    assert.equal(job[6], "17010000");
    const extra1 = sub[1],
      extra2 = "00".repeat(sub[2]);
    checkPayout(
      Buffer.from(job[2] + extra1 + extra2 + job[3], "hex"),
      payoutScript(minerAddress),
      payoutScript(serviceAddress),
    );
    assert.equal(difficulty, difficultyTarget);
    if (difficultyTarget === 512) return socket;
    const nonce = renewed
      ? softwareShare({ job, extra1, extra2, difficulty, minerAddress, serviceAddress })
      : "00000000";
    send(3, "mining.submit", [settings.username, job[0], extra2, job[7], nonce]);
    sent = true;
  }
  throw new Error("No share response");
}
