import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const operator = fileURLToPath(new URL("../staging/operator", import.meta.url));
const mock = readFileSync(new URL("access-mock.mjs", import.meta.url));
const original = [
  {
    GroupId: "sg-11112222",
    Description: "other",
    SecurityGroupRuleId: "sgr-fb",
    IsEgress: false,
    CidrIpv4: "192.0.2.3/32",
    IpProtocol: "tcp",
    FromPort: 444,
    ToPort: 444,
  },
  {
    GroupId: "sg-11112222",
    Description: "bitaxe-regtest-viewer",
    SecurityGroupRuleId: "sgr-fc",
    IsEgress: true,
    CidrIpv4: "0.0.0.0/0",
  },
  {
    GroupId: "sg-11113333",
    Description: "bitaxe-regtest-operator",
    SecurityGroupRuleId: "sgr-fd",
    IsEgress: false,
    CidrIpv4: "192.0.2.2/32",
  },
];
let bin, state;
const read = () => JSON.parse(readFileSync(state, "utf8"));
const grants = () =>
  read()
    .rules.slice(original.length)
    .map((r) => [r.Description, r.CidrIpv4, r.FromPort]);
const ownerRows = [443, 3333, 3334].map((port) => [
  "bitaxe-regtest-operator",
  "192.0.2.1/32",
  port,
]);
const viewerRows = [["bitaxe-regtest-viewer", "192.0.2.2/32", 443]];

beforeEach(() => {
  bin = mkdtempSync(join(tmpdir(), "operator-cli-"));
  state = join(bin, "state");
  writeFileSync(state, JSON.stringify({ rules: original, seq: 0, calls: [], lookups: 0 }));
  symlinkSync(process.execPath, join(bin, "node"));
  for (const tool of ["bash", "jq", "sleep"]) {
    const source = execFileSync("which", [tool], { encoding: "utf8" }).trim();
    symlinkSync(source, join(bin, tool));
  }
  for (const tool of ["aws", "curl"]) writeFileSync(join(bin, tool), mock, { mode: 0o700 });
});
afterEach(() => rmSync(bin, { recursive: true, force: true }));

function run(command, env = {}, success = true) {
  const child = spawnSync(operator, [command], {
    env: {
      PATH: bin,
      ACCESS_STATE: state,
      VIEWER_IPV4: "192.0.2.2",
      CLIENT_IPV4: "192.0.2.1",
      ...env,
    },
    timeout: 10000,
    encoding: "utf8",
  });
  assert.ifError(child.error);
  assert.equal(child.status === 0, success, child.stderr);
  assert.doesNotMatch(child.stdout + child.stderr, /192\.0\.2\./);
  return child.stderr;
}

test("opening and closing the viewer preserves operator ports and unrelated rules", () => {
  run("open");
  run("viewer-open");
  assert.deepEqual(grants(), [...ownerRows, ...viewerRows]);
  run("viewer-open");
  assert.equal(read().lookups, 1);
  assert.equal(read().seq, 4);
  run("viewer-close");
  assert.deepEqual(grants(), ownerRows);
  run("close");
  assert.deepEqual(read().rules, original);
});

test("operator address rotation and closure leave viewer HTTPS intact", () => {
  run("viewer-open");
  run("open");
  run("open", { CLIENT_IPV4: "192.0.2.8" });
  assert.deepEqual(grants(), [
    ...viewerRows,
    ...ownerRows.map(([role, , port]) => [role, "192.0.2.8/32", port]),
  ]);
  run("close");
  assert.deepEqual(grants(), viewerRows);
  run("close-all");
  assert.deepEqual(read().rules, original);
});

test("close-all cleans both roles and is safe to repeat", () => {
  run("open");
  run("viewer-open");
  run("close-all");
  run("close-all");
  assert.deepEqual(read().rules, original);
});

test("invalid viewer input never invokes AWS and does not trigger IP lookup", () => {
  for (const ip of [
    "",
    "192.0.2.1/24",
    "0.0.0.0",
    "001.1.1.1",
    "127.0.0.1",
    "256.1.1.1",
    "224.0.0.1",
    "::1",
    "192.0.2.1\n192.0.2.2",
  ]) {
    run("viewer-open", { VIEWER_IPV4: ip }, false);
  }
  run("mainnet", {}, false);
  assert.deepEqual(read().calls, []);
  assert.equal(read().lookups, 0);
});

test("a shared public address cannot be assigned both roles", () => {
  run("open");
  run("viewer-open", { VIEWER_IPV4: "192.0.2.1" }, false);
  assert.deepEqual(grants(), ownerRows);
});

test("failed IP discovery leaves both grants untouched", () => {
  run("open");
  run("viewer-open");
  run("open", { FAIL_AT: "ip" }, false);
  assert.deepEqual(grants(), [...ownerRows, ...viewerRows]);
});

for (const stage of ["response-lost", "negative-response", "verify"]) {
  test("failed viewer authorization removes only viewer grants: " + stage, () => {
    run("open");
    run("viewer-open", { FAIL_AT: stage }, false);
    assert.deepEqual(grants(), ownerRows);
  });
}

test("unconfirmed cleanup is visible and a later viewer close recovers safely", () => {
  run("open");
  const warning = run("viewer-open", { FAIL_AT: "cleanup-failed" }, false);
  assert.match(warning, /cleanup unconfirmed/);
  run("viewer-close");
  assert.deepEqual(grants(), ownerRows);
});

test("cleanup fails visibly if revocation succeeds but leaves the grant behind", () => {
  run("viewer-open");
  const warning = run("viewer-close", { FAIL_AT: "not-revoked" }, false);
  assert.match(warning, /cleanup failed/);
  run("viewer-close");
  assert.deepEqual(read().rules, original);
});

test("a broader pre-existing IPv4 grant blocks opening a narrower viewer rule", () => {
  const existing = read();
  existing.rules.push({
    GroupId: "sg-11112222",
    Description: "unmanaged",
    SecurityGroupRuleId: "sgr-fe",
    IsEgress: false,
    CidrIpv4: "192.0.2.0/24",
    IpProtocol: "tcp",
    FromPort: 3333,
    ToPort: 3334,
  });
  writeFileSync(state, JSON.stringify(existing));
  run("viewer-open", {}, false);
  assert.deepEqual(read().rules, existing.rules);
});
