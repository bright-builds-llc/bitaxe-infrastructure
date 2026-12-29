import { generateKeyPairSync, sign } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { hostname, requireCondition as check } from "./worker.mjs";

// Disposable test identities. No credential or private key crosses the browser bridge.
function identity(host) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return (purpose, nonce) => {
    check(["pair", "relay"].includes(purpose) && /^[A-Za-z0-9_-]{43}$/.test(nonce), "challenge");
    return {
      publicKey: publicKey.export({ format: "jwk" }).x,
      signature: sign(
        null,
        Buffer.from([`bitaxe-${purpose}-v1`, host, nonce].join("\n")),
        privateKey,
      ).toString("base64url"),
    };
  };
}

// A limited encoder for the known AUTH and TELEMETRY messages in relay.proto.
export function envelope(values) {
  const bytes = [];
  function uint(value) {
    while (value >= 128) {
      bytes.push((value & 127) | 128);
      value >>>= 7;
    }
    bytes.push(value);
  }
  for (const [field, value] of Object.entries(values)) {
    const tag = Number(field) << 3;
    if (typeof value === "string") {
      const buf = Buffer.from(value);
      uint(tag | 2);
      uint(buf.length);
      bytes.push(...buf);
    } else {
      uint(tag);
      uint(value);
    }
  }
  return bytes;
}

export function sample(index, sequence) {
  return envelope({
    1: 6,
    5: sequence,
    6: index === 0 ? 1200000 : 410000,
    7: 16000,
    8: 46000,
    9: 4100,
    10: sequence * 10,
    11: 0,
    12: sequence * 10,
    13: 1,
    14: "sim",
    15: index === 0 ? "Gamma 601" : "Ultra 205",
  });
}

async function installSimulator(page, host) {
  const devices = [identity(host), identity(host)];
  let paired = 0;
  await page.exposeFunction("pairFixture", (request) => {
    const [command, requestedHost, nonce] = request.trim().split(" ");
    check(
      command === "bwg-pair" && requestedHost === host && paired < 2,
      "unexpected serial command",
    );
    return "BWG_PAIR " + JSON.stringify(devices[paired++]("pair", nonce)) + "\n";
  });
  await page.exposeFunction("relayFixture", (index, nonce) => {
    const proof = devices[index]("relay", nonce);
    return envelope({ 1: 2, 3: proof.publicKey, 4: proof.signature });
  });
  await page.evaluate(() => {
    Object.defineProperty(navigator, "serial", {
      value: {
        requestPort: async () => {
          let input;
          return {
            open: async () => {},
            close: async () => {},
            readable: new ReadableStream({
              start(controller) {
                input = controller;
              },
            }),
            writable: new WritableStream({
              async write(bytes) {
                const reply = await window.pairFixture(new TextDecoder().decode(bytes));
                input.enqueue(new TextEncoder().encode(reply));
              },
            }),
          };
        },
      },
    });
    window.fleetSockets = [];
    window.fleetRevocations = [];
  });
  return devices;
}

async function connect(page, index, expectRevoked = false) {
  const response = await page.evaluate(
    ({ index, expectRevoked }) =>
      new Promise((resolve) => {
        const ws = new WebSocket(
          (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/api/relay",
        );
        const timeout = setTimeout(() => {
          ws.close();
          resolve("timeout");
        }, 8000);
        const finish = (result) => {
          clearTimeout(timeout);
          resolve(result);
        };
        ws.binaryType = "arraybuffer";
        ws.onmessage = async (event) => {
          const bytes = new Uint8Array(event.data);
          if (bytes[0] !== 8) return finish("invalid");
          if (bytes[1] === 1 && bytes[2] === 18 && bytes[3] === 43 && bytes.length === 47) {
            try {
              const auth = await window.relayFixture(
                index,
                new TextDecoder().decode(bytes.slice(4)),
              );
              ws.send(Uint8Array.from(auth));
            } catch {
              finish("sign-error");
            }
          } else if (bytes[1] === 3 && !expectRevoked) {
            window.fleetSockets[index] = ws;
            finish("ready");
          } else if (bytes[1] === 4) {
            window.fleetRevocations[index] = true;
            finish("revoked");
          } else {
            ws.close();
            finish("unexpected");
          }
        };
        ws.onerror = () => finish("socket-error");
        ws.onclose = () => finish("closed");
      }),
    { index, expectRevoked },
  );
  check(response === (expectRevoked ? "revoked" : "ready"), "relay handshake");
}

async function send(page, index, sequence) {
  await page.evaluate(
    ({ index, frame }) => window.fleetSockets[index].send(Uint8Array.from(frame)),
    { index, frame: sample(index, sequence) },
  );
}

async function revoke(page, label, index) {
  page.once("dialog", (dialog) => dialog.accept());
  await page
    .locator("tbody tr")
    .filter({ hasText: label })
    .getByText("Revoke", { exact: true })
    .click();
  await page.waitForFunction((idx) => window.fleetRevocations[idx] === true, index);
  await page.locator("tbody tr").filter({ hasText: label }).waitFor({ state: "detached" });
}

async function checkExport(page, count, sequence) {
  const ok = await page.evaluate(
    async ({ count, sequence }) => {
      const current = await (await fetch("/api/fleet")).json();
      if (
        current.devices.length !== count ||
        current.devices.some(
          (device) => device.state !== "Online" || device.sample.sequence !== sequence,
        )
      )
        return false;
      const exportResponse = await fetch("/api/export?period=24h");
      const csv = await exportResponse.text();
      return (
        exportResponse.ok &&
        exportResponse.headers.get("content-type").startsWith("text/csv") &&
        csv.includes("Test Studio,") &&
        csv.includes(",410,16,46,4100") &&
        csv.includes("Test Workshop,") === (count === 2)
      );
    },
    { count, sequence },
  );
  check(ok, "fleet sample or CSV mismatch");
}

/** Run after a fresh virtual passkey login. Restrict this test to the regtest host or localhost. */
export async function pairFleet(page, phase) {
  const { origin, hostname: host, protocol } = new URL(page.url());
  check(
    origin === "https://" + hostname || (host === "localhost" && protocol === "http:"),
    "unexpected fleet host",
  );
  const empty = await page.evaluate(async () => {
    const result = await fetch("/api/fleet");
    return result.ok && (await result.json()).devices.length === 0;
  });
  check(empty, "requires empty test fleet");
  phase("Pairing two simulated USB miners with fresh passkey checks");
  const devices = await installSimulator(page, host);
  const labels = ["Test Workshop", "Test Studio"];
  for (const label of labels) {
    await page.getByRole("button", { name: "+ Pair miner" }).click();
    await page.getByLabel("Miner name").fill(label);
    await page.getByText("Confirm passkey").click();
    await page.getByText("Select USB miner").click();
    await page.locator("tbody tr").filter({ hasText: label }).waitFor();
  }
  phase("Checking two authenticated relay connections and the account CSV");
  for (const index of [0, 1]) {
    await connect(page, index);
    await send(page, index, 1);
  }
  await page.waitForFunction(() => document.querySelectorAll("tbody tr .ok").length === 2);
  await checkExport(page, 2, 1);
  return {
    labels,
    proof: (index, nonce) => devices[index]("pair", nonce),
    async refresh(sequence) {
      for (const index of [0, 1]) await send(page, index, sequence);
      await page.waitForFunction(async (n) => {
        const devices = (await (await fetch("/api/fleet")).json()).devices;
        return devices.length === 2 && devices.every((device) => device.sample?.sequence === n);
      }, sequence);
      await checkExport(page, 2, sequence);
    },
  };
}

export async function rehearseFleet(page, phase) {
  const { labels } = await pairFleet(page, phase);
  const { protocol } = new URL(page.url());
  phase("Checking scoped revocation and telemetry continuity");
  await revoke(page, labels[0], 0);
  await connect(page, 0, true);
  await sleep(1100);
  await send(page, 1, 2);
  await page.waitForFunction(() => document.querySelector("tbody")?.textContent.includes("20 / 0"));
  await checkExport(page, 1, 2);
  phase("Revoking the second synthetic identity");
  await revoke(page, labels[1], 1);
  return {
    simulatedMiners: 2,
    relay: protocol === "https:" ? "wss" : "ws",
    accountCsv: true,
    revokedReconnectRefused: true,
    otherMinerContinued: true,
    revokedBoth: true,
  };
}
