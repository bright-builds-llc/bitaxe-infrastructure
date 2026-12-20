// Substitute only the fixture inputs of the pinned fake device. Production Gate JS stays untouched.
import assert from "node:assert/strict";
const root = ".codex/preflight/";
const config = await Bun.file(root + "page.json").json();
const trust = await Bun.file(root + "trust/trust.json").json();
for (const board of ["601", "205"]) {
  const capability = await Bun.file(root + "trust/capability-" + board + ".json").json();
  const inputs = [
    ['"a".repeat(40)', config.worker.expectedFirmwareSourceCommit],
    ['"b".repeat(64)', config.worker.expectedAppElfSha256],
    ["signerVectors.trust", trust.workLeaseAuthority],
    ["reply(request, capabilityFixture)", capability],
  ];
  const result = await Bun.build({
    entrypoints: ["scripts/preflight/simulator.mjs"],
    format: "iife",
    target: "browser",
    plugins: [
      {
        name: "regtest-serial-fixture",
        setup(builder) {
          builder.onLoad({ filter: /\/production-path-rehearsal-device\.ts$/ }, async ({ path }) => {
            let source = await Bun.file(path).text();
            for (const [key, value] of inputs) {
              assert.equal(source.split(key).length, 2);
              const replacement = JSON.stringify(value);
              source = source.replace(key, () =>
                key.startsWith("reply") ? "reply(request, " + replacement + ")" : replacement,
              );
            }
            return { contents: source, loader: "ts" };
          });
        },
      },
    ],
  });
  assert(result.success && result.outputs.length === 1);
  await Bun.write(root + "sim-" + board + ".js", result.outputs[0]);
}
