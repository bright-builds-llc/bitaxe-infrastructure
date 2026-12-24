// Separate opt-in M3 backend, accessible only from the local Gate adapter.
import { readFileSync, writeFileSync } from "node:fs";
import { fixtureConfig } from "./pool-gated.mjs";
import { sessionTerms, stagedLimits } from "./pool-earned-work.mjs";
import { startVerifier } from "./pool-earned-server.mjs";

/** Bind the adapter's dedicated password and approved test addresses to the host markers. */
export function earnedConfig(env, chain, mountinfo) {
  const { miner, service } = fixtureConfig(env, chain, mountinfo);
  const board = env.BWG_EARNED_BOARD;
  const terms = sessionTerms({
    minerAddress: env.MINER_ADDRESS,
    serviceAddress: env.SERVICE_ADDRESS,
    password: env.BWG_POOL_UPSTREAM_PASSWORD,
  });
  if (miner !== terms.miner || service !== terms.service) {
    throw new Error("Expected a supported board and matching regtest scripts");
  }
  return { board, terms, limits: stagedLimits(board) };
}

if (import.meta.main) {
  const { limits, terms } = earnedConfig(
    process.env,
    readFileSync("/run/bwg-chain", "utf8"),
    readFileSync("/proc/self/mountinfo", "utf8"),
  );
  const report = (stats) => writeFileSync("/run/bwg-earned-report.json", JSON.stringify(stats), { mode: 0o600 });
  const server = await startVerifier(terms, limits, report);
  process.once("SIGTERM", server.close);
  process.once("SIGINT", server.close);
  console.log("Isolated regtest verifier ready on loopback");
  console.log(JSON.stringify(await server.done));
}
