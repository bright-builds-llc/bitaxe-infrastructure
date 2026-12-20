// Operator supplies only disposable regtest destinations from the isolated host.
import { readFileSync } from "node:fs";
import { payoutScript, submitRegtestBlock } from "./worker.mjs";

const input = JSON.parse(readFileSync(0, "utf8"));
payoutScript(input.minerAddress);
payoutScript(input.serviceAddress);
const socket = await submitRegtestBlock(input);
socket.destroy();
console.log("Independent TLS submission acknowledged. Checking Core.");
