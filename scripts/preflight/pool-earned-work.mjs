// Pure share checks for the isolated M3 fixture. No RPC, chain or block submission path.
import { createHash } from "node:crypto";
import { checkPayout, payoutScript } from "../rehearsal/worker.mjs";

const difficultyOne = 65535n << 208n;

/** The staging binary has no software difficulty selector or configurable port. */
export function stagedLimits(board) {
  if (!["601", "205"].includes(board)) throw new Error("Unexpected test board");
  const difficulty = board === "601" ? 512 : 256;
  const target = difficultyOne / BigInt(difficulty);
  return Object.freeze({ port: 3341, difficulty, target, budget: 2 ** 46, lifetime: 900_000 });
}
const amount = 5_000_000_000n;
const fee = (amount * 210n) / 10_000n;
const prefix = "0200000001" + "00".repeat(32) + "ffffffff1003010001";
const word = /^[0-9a-f]{8}$/i;
const sha = (bytes) => createHash("sha256").update(bytes).digest();
const hash256 = (bytes) => sha(sha(bytes));
const hex32 = (number) => number.toString(16).padStart(8, "0");

function output(value, script) {
  const head = Buffer.alloc(9);
  head.writeBigUInt64LE(value);
  head[8] = script.length / 2;
  return head.toString("hex") + script;
}

/** Parse fixed regtest terms. Authentication always uses the adapter's rewritten identity. */
export function sessionTerms({ minerAddress, serviceAddress, password }) {
  const miner = payoutScript(minerAddress);
  const service = payoutScript(serviceAddress);
  if (miner === service || typeof password !== "string" || !/^[0-9a-f]{64}$/.test(password)) {
    throw new Error("Distinct regtest recipients and a dedicated adapter secret required");
  }
  return Object.freeze({ minerAddress, miner, service, password });
}

/** Freeze one job, its assigned share target and the negotiated version mask. */
export function issueJob({ minerAddress, miner, service }, token, seconds, { difficulty, target }, mask) {
  if (!/^[0-9a-f]{64}$/.test(token)) {
    throw new Error("Invalid fixture profile");
  }
  const work = (1n << 256n) / (target + 1n);
  // This cannot extend a real chain. Use a null parent, non-genesis input and
  // random per-connection OP_RETURN commitment. Keep hard nBits even in tests.
  const suffix =
    "ffffffff05" +
    output(amount - fee, miner) +
    output(fee, service) +
    output(0n, "6a24aa21a9ed" + "00".repeat(32)) +
    output(0n, "6a00") +
    output(0n, "6a20" + token) +
    "00000000";
  const id = token.slice(0, 8);
  const extra1 = token.slice(8, 16);
  const time = hex32(seconds);
  const params = Object.freeze([
    id, "00".repeat(32), prefix, suffix, Object.freeze([]), "20000000", "17010000", time, true,
  ]);
  checkPayout(Buffer.from(prefix + extra1 + "00".repeat(8) + suffix, "hex"), miner, service);
  return Object.freeze({ id, extra1, time, minerAddress, params, mask, difficulty, target, work });
}

/** Reconstruct the standard 80-byte header from the frozen job and a worker submit. */
export function checkShare(job, params) {
  if (params.length < 5 || params.length > 6 || params.some((value) => typeof value !== "string")) {
    return { error: 20 };
  }
  const [user, id, extra2, time, nonce, maybeBits] = params;
  if (user !== job.minerAddress) return { error: 24 };
  if (id !== job.id || time.toLowerCase() !== job.time) return { error: 21 };
  if (!/^[0-9a-f]{16}$/i.test(extra2) || !word.test(nonce)) return { error: 20 };
  const bits = Number.parseInt(maybeBits ?? "0", 16);
  if (maybeBits !== undefined && (!job.mask || !word.test(maybeBits) || (bits & ~job.mask))) {
    return { error: 20 };
  }
  const coinbase = Buffer.from(job.params[2] + job.extra1 + extra2 + job.params[3], "hex");
  const header = Buffer.alloc(80);
  header.writeUInt32LE(Number.parseInt(job.params[5], 16) | bits);
  // The previous block is zero and the only transaction is a non-witness coinbase.
  hash256(coinbase).copy(header, 36);
  header.writeUInt32LE(Number.parseInt(time, 16), 68);
  header.writeUInt32LE(Number.parseInt(job.params[6], 16), 72);
  header.writeUInt32LE(Number.parseInt(nonce, 16), 76);
  const hash = hash256(header).reverse().toString("hex");
  if (BigInt("0x" + hash) > job.target) return { error: 23 };
  return { hash, work: job.work };
}
