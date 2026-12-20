// Regtest only. A single CPU result proves adapter accounting before the fixture.
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { connect } from "node:tls";

export const hostname = "regtest.bitaxe.brightbuildsllc.us";
export const endpoint = `stratum+ssl://${hostname}:3334/`;

export function requireCondition(condition, reason) {
  if (!condition) throw new Error(reason);
}

const digest = (value) => createHash("sha256").update(value).digest();
const hash256 = (value) => digest(digest(value));
const reverse = (value) => Buffer.from(value, "hex").reverse();
const alphabet = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const target = BigInt("0x7fffff" + "00".repeat(29));

/** Decode the deployment's native regtest v0 addresses for exact script comparison. */
export function payoutScript(address) {
  requireCondition(/^bcrt1q[a-z0-9]{38}$/.test(address), "expected bcrt1q address");
  const words = Array.from(address.slice(5), (char) => alphabet.indexOf(char));
  requireCondition(
    words.every((v) => v >= 0),
    "unexpected address encoding",
  );
  const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let state = 1;
  for (const value of [3, 3, 3, 3, 0, 2, 3, 18, 20, ...words]) {
    const top = state >>> 25;
    state = ((state & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i++) if (top & (1 << i)) state ^= generators[i];
  }
  requireCondition(state === 1, "address checksum mismatch");
  let payload = 0n;
  for (const word of words.slice(1, -6)) payload = (payload << 5n) | BigInt(word);
  return "0014" + payload.toString(16).padStart(40, "0");
}

export function checkPayout(tx, minerScript, serviceScript) {
  // Single-input, non-witness Stratum serialization with small, canonical lengths.
  requireCondition(
    tx.length >= 60 &&
      tx[4] === 1 &&
      tx.subarray(5, 37).equals(Buffer.alloc(32)) &&
      tx.readUInt32LE(37) === 0xffffffff &&
      tx[41] <= 100,
    "unexpected coinbase input",
  );
  let offset = 42 + tx[41] + 4;
  requireCondition(tx[offset++] === 5, "unexpected output count");
  const outputs = [];
  for (let i = 0; i < 5; i++) {
    const value = tx.readBigUInt64LE(offset);
    const length = tx[offset + 8];
    offset += 9;
    requireCondition(length < 253 && offset + length <= tx.length - 4, "invalid script");
    outputs.push({ value, script: tx.subarray(offset, offset + length).toString("hex") });
    offset += length;
  }
  requireCondition(offset === tx.length - 4, "unexpected trailing data");
  const [miner, service, ...extra] = outputs;
  requireCondition(
    minerScript !== serviceScript &&
      miner.script === minerScript &&
      service.script === serviceScript,
    "recipient mismatch",
  );
  requireCondition(
    extra.every((o) => o.value === 0n && o.script.startsWith("6a")) &&
      extra[0].script.startsWith("6a24aa21a9ed"),
    "unexpected commitment",
  );
  requireCondition(
    service.value > 0n && service.value === ((miner.value + service.value) * 210n) / 10000n,
    "service share mismatch",
  );
}

/** Select a scaled test share, or a full block only for the independent regtest pool. */
export function share(job, coinbase, difficulty, block = false) {
  requireCondition(
    job[6] === "207fffff" && difficulty >= 1e-10 && difficulty <= 4e-10,
    "expected scaled regtest difficulty",
  );
  requireCondition(
    /^[0-9a-f]{64}$/i.test(job[1]) && [job[5], job[7]].every((s) => /^[0-9a-f]{8}$/i.test(s)),
    "invalid job",
  );
  let root = hash256(coinbase);
  for (const sibling of job[4]) {
    requireCondition(/^[a-f0-9]{64}$/i.test(sibling), "invalid branch");
    root = hash256(Buffer.concat([root, Buffer.from(sibling, "hex")]));
  }
  const header = Buffer.concat([
    reverse(job[5]),
    Buffer.from(job[1], "hex").swap32(),
    root,
    reverse(job[7]),
    reverse(job[6]),
    Buffer.alloc(4),
  ]);
  const ceiling = BigInt(Math.floor(((65535 * 2 ** 208) / difficulty) * 0.9999));
  for (let n = 0; n < 2048; n++) {
    header.writeUInt32LE(n, 76);
    const digest = BigInt("0x" + hash256(header).reverse().toString("hex"));
    if (digest <= ceiling && (block ? digest <= target : digest > target)) return n.toString(16).padStart(8, "0");
  }
  throw new Error("no qualifying regtest share");
}

export async function startWorker(settings, input, forwardedPort) {
  requireCondition(
    settings.endpoint === endpoint && settings.username && settings.password,
    "unexpected lease",
  );
  return submit(settings, input, forwardedPort, false);
}

/** Only the independent regtest port accepts this synthetic test payout identity. */
export function submitRegtestBlock(input) {
  const settings = { username: input.minerAddress + ".ordinary", password: "x" };
  return submit(settings, input, undefined, true);
}

async function submit(settings, input, forwardedPort, block) {
  const socket = connect({
    host: forwardedPort ? "127.0.0.1" : hostname,
    port: forwardedPort ?? (block ? 3333 : 3334),
    servername: hostname,
    rejectUnauthorized: true,
    minVersion: "TLSv1.2",
  });
  const send = (id, method, params) => socket.write(JSON.stringify({ id, method, params }) + "\n");
  const timeout = setTimeout(() => socket.destroy(), 30_000);
  let sub, job, difficulty;
  let authorized = false;
  let pending = false;
  let attempts = 0;
  let accepted = false;
  socket.on("error", () => socket.destroy());
  try {
    const lines = createInterface({ input: socket });
    socket.once("secureConnect", () => {
      send(1, "mining.subscribe", ["bwg-regtest/1"]);
    });
    for await (const line of lines) {
      const msg = JSON.parse(line);
      if (msg.id === 1) {
        sub = msg.result;
        requireCondition(sub && Number.isInteger(sub[2]) && sub[2] <= 32, "subscription failed");
        send(2, "mining.authorize", [settings.username, settings.password]);
      }
      if (msg.id === 2) {
        requireCondition(msg.result === true, "worker refused");
        authorized = true;
      }
      if (msg.method === "mining.set_difficulty") difficulty = msg.params[0];
      if (msg.method === "mining.notify") job = msg.params;
      if (msg.id >= 3) {
        if (msg.result === true) {
          accepted = true;
          return socket;
        }
        requireCondition(msg.error?.[0] === 21 && attempts < 3, "share refused");
        pending = false;
      }
      if (!authorized || !job || !difficulty || pending) continue;
      const extra = (++attempts).toString(16).padStart(2 * sub[2], "0");
      const coinbase = Buffer.from(job[2] + sub[1] + extra + job[3], "hex");
      checkPayout(coinbase, payoutScript(input.minerAddress), payoutScript(input.serviceAddress));
      const nonce = share(job, coinbase, difficulty, block);
      send(2 + attempts, "mining.submit", [settings.username, job[0], extra, job[7], nonce]);
      pending = true;
      job = undefined;
    }
    throw new Error("No share acknowledgement");
  } finally {
    clearTimeout(timeout);
    if (!accepted) socket.destroy();
  }
}
