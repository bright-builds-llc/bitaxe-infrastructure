// Use fresh loopback services only. The ordinary clients and wallet never receive Gate credentials.
import assert from "node:assert/strict";
import { connect } from "node:net";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

function listening(port) {
  return new Promise((done, fail) => {
    const socket = connect(port, "127.0.0.1");
    socket.setTimeout(1000, () => socket.destroy(new Error("Probe timed out")));
    socket.once("error", (err) => (err.code === "ECONNREFUSED" ? done(false) : fail(err)));
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
  });
}

async function checkPorts(ports, expected) {
  for (let attempt = 0; attempt < 80; attempt++) {
    if ((await Promise.all(ports.map(listening))).every((up) => up === expected)) return;
    await sleep(150);
  }
  assert.fail("Unexpected Gate or adapter listener state");
}

/** Hold both ordinary Stratum clients across a real Gate and adapter stop and restart. */
export async function independence(roles, ports) {
  assert.equal(roles.length, 2);
  await checkPorts(ports, true);
  const cwd = resolve("../hydrapool-p1-port");
  const control = Bun.spawn(["bash", "scripts/p1/regtest.sh", "210"], {
    cwd,
    env: {
      HOME: process.env.HOME,
      PATH: process.env.PATH,
      P1_GATE_DRILL: "1",
      GATE_ROOT: resolve("../bitaxe-turnstile-system"),
      HYDRAPOOL_BINARY: resolve(process.env.HYDRAPOOL_BINARY ?? cwd + "/target/debug/hydrapool"),
    },
    stdout: "pipe",
    stderr: "inherit",
    stdin: "pipe",
  });
  const timeout = setTimeout(() => control.kill(), 180_000);
  const input = createInterface({ input: Readable.fromWeb(control.stdout) })[Symbol.asyncIterator]();
  try {
    assert.equal((await input.next()).value, "jobs-ready");
    assert(roles.every(({ proc }) => proc.exitCode === null));
    for (const { proc } of roles) proc.kill();
    await Promise.all(roles.map(({ proc }) => proc.exited));
    await checkPorts(ports, false);
    control.stdin.write("gate-down\n");
    await control.stdin.flush();
    assert.equal((await input.next()).value, "block-confirmed");
    await checkPorts(ports, false);
    const running = roles.map(({ restart }) => restart());
    await checkPorts(ports, true);
    control.stdin.write("gate-up\n");
    control.stdin.end();
    const report = JSON.parse((await input.next()).value);
    assert.equal(await control.exited, 0);
    assert(running.every((proc) => proc.exitCode === null));
    assert.equal(report.network, "regtest");
    assert.equal(report.basisPoints, 210);
    assert.equal(report.reconnects, 0);
    assert.equal(report.crossSessionRefusals, 2);
    assert.equal(report.confirmedBlocks.length, 2);
    const [one, two] = report.confirmedBlocks;
    assert.equal(two.height, one.height + 1);
    assert.deepEqual([one.serviceSats, two.serviceSats], [105000021, 105000022]);
    console.log("Ordinary pool confirmed blocks with Gate down and restored", one.height, two.height);
  } finally {
    clearTimeout(timeout);
    if (control.exitCode === null) {
      control.kill();
      await control.exited;
    }
  }
}
