#!/usr/bin/env node
// Hermetic command doubles for transport-host. No Docker socket or network.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { createHash, randomBytes } from "node:crypto";

const command = basename(process.argv[1]);
const args = process.argv.slice(2);
const log = (line) => appendFileSync("events", line + "\n");
const json = (file) => JSON.parse(readFileSync("runtime/" + file, "utf8"));
const report = (data) => writeFileSync("runtime/preview-report.json", JSON.stringify(data));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function docker() {
  switch (args[0]) {
    case "image":
      return console.log("test-image");
    case "inspect":
      if (args.includes("{{json .Config.Env}}")) {
        const starts = process.env.STALE_REFERENCE || args.at(-1) === "bitaxe-preview-reference" ? 1 : 0;
        return console.log(JSON.stringify(["MAIL_MODE=local", "BWG_RENEWAL_ORIGIN=http://127.0.0.1:3001", "BWG_RENEWAL_STARTS=" + starts]));
      }
      if (args.includes("{{.Image}}")) return console.log("test-image");
      if (args.includes("{{.State.Running}}")) return console.log("true");
      return console.log("regtest");
    case "container":
      return;
    case "cp":
      return writeFileSync("runtime/preview.html", "<main>\nlabel, input, button:not([hidden]) {");
    case "run": {
      const name = args[args.indexOf("--name") + 1];
      const secret = process.env.BWG_POOL_UPSTREAM_PASSWORD;
      if (secret && (args.some((arg) => arg.includes(secret)) || !/^[a-f0-9]{64}$/.test(secret))) {
        throw new Error("Unsafe credential");
      }
      if (name.endsWith("pool") && secret) {
        if (!args.includes("BWG_POOL_UPSTREAM_PASSWORD") || !args.includes(process.env.MOCK_HOME + "/chain:/run/bwg-chain:ro")) {
          throw new Error("Missing isolated verifier setting");
        }
        writeFileSync("credential-digest", digest(secret));
        report({ difficulty: args.includes("BWG_EARNED_BOARD=601") ? 512 : 256, accepted: 0, sessions: 0 });
      }
      if (name.endsWith("adapter")) {
        const port = secret ? "3341" : "3340";
        if (!args.includes("BWG_POOL_UPSTREAM_STRATUM_ADDRESS=127.0.0.1:" + port)) {
          throw new Error("Unexpected adapter port");
        }
        if (secret && (!args.includes("BWG_POOL_UPSTREAM_PASSWORD") ||
            readFileSync("credential-digest", "utf8") !== digest(secret))) {
          throw new Error("Adapter credential mismatch");
        }
      }
      if (name.endsWith("reference") && !args.includes("BWG_RENEWAL_STARTS=1")) {
        throw new Error("Issuance disabled");
      }
      return log("run " + name);
    }
    case "start":
    case "stop":
    case "rm":
      return log(args.join(" "));
    case "exec":
      if (process.env.FAIL_SQL) process.exit(1);
      log("expiry check");
      return console.log("0");
    default:
      throw new Error("Unexpected Docker command");
  }
}

switch (command) {
  case "docker":
    docker();
    break;
  case "curl":
    if (args.includes("%{http_code}")) console.log(json("preview.json").maybeManagementRenewal ? 200 : 404);
    break;
  case "ss":
    if (/^sport = :334[01]$/.test(args.at(-1))) console.log("LISTEN");
    break;
  case "flock":
  case "sleep":
    break;
  case "base64":
    process.stdout.write(Buffer.from(readFileSync(0, "utf8"), "base64"));
    break;
  case "sha256sum":
    if (readFileSync(0, "utf8").split(" ")[0] !== digest(readFileSync("runtime/preview.mjs"))) process.exit(1);
    break;
  case "openssl":
    console.log(randomBytes(32).toString("hex"));
    break;
  case "install":
    report({});
    break;
  case "sed":
    appendFileSync("runtime/preview.html", "Isolated transport test");
    break;
  case "bitcoin-cli":
    if (args.at(-1) === "getblockchaininfo") console.log('{"chain":"regtest"}');
    else console.log(JSON.stringify({
      isvalid: true, address: args.at(-1), scriptPubKey: "0014" + (args.at(-1) === "bcrt1qm" ? "ab" : "cd").repeat(20),
    }));
    break;
  default:
    throw new Error("Unexpected mock command");
}
