// Imported by software tests only. Never expose the scaled share target to an ASIC.
import { createHash } from "node:crypto";
import { checkPayout, payoutScript } from "../rehearsal/worker.mjs";
import { startVerifier } from "./pool-earned-server.mjs";
import { sessionTerms } from "./pool-earned-work.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest();
const reverse = (hex) => Buffer.from(hex, "hex").reverse();

export const softwareLimits = Object.freeze({
  port: 0,
  difficulty: 1e-7,
  target: (65535n << 208n) * 10_000_000n,
  budget: 8 * 429,
  lifetime: 120_000,
});

/** Start a disposable software-only run with an ephemeral loopback port. */
export function listenSoftware(settings) {
  return startVerifier(sessionTerms(settings), softwareLimits);
}

/** Produce one standard submit nonce for this isolated software job only. */
export function softwareShare({ job, extra1, extra2, difficulty, minerAddress, serviceAddress }) {
  if (difficulty !== 1e-7 || job[1] !== "00".repeat(32) || job[4].length !== 0 ||
      job[5] !== "20000000" || job[6] !== "17010000" || !/^[0-9a-f]{8}$/.test(job[7]) ||
      !/^[0-9a-f]{8}$/i.test(extra1) || !/^[0-9a-f]{16}$/i.test(extra2)) {
    throw new Error("Expected a software-only fixture job");
  }
  const tx = Buffer.from(job[2] + extra1 + extra2 + job[3], "hex");
  checkPayout(tx, payoutScript(minerAddress), payoutScript(serviceAddress));
  const header = Buffer.concat([
    reverse(job[5]), Buffer.alloc(32), sha(sha(tx)), reverse(job[7]), reverse(job[6]), Buffer.alloc(4),
  ]);
  const ceiling = (65535n * 10_000_000n) << 208n;
  for (let nonce = 0; nonce < 32_768; nonce++) {
    header.writeUInt32LE(nonce, 76);
    if (BigInt("0x" + sha(sha(header)).reverse().toString("hex")) <= ceiling) {
      return nonce.toString(16).padStart(8, "0");
    }
  }
  throw new Error("No qualifying software share within the attempt limit");
}
