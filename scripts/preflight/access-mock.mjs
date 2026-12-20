#!/usr/bin/env node
// Offline CLI doubles. The test PATH contains no AWS CLI or network-capable curl.
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import assert from "node:assert/strict";

const { ACCESS_STATE: file, FAIL_AT: fail, CLIENT_IPV4: ip } = process.env;
const state = JSON.parse(readFileSync(file, "utf8"));
const args = process.argv.slice(2);
const flag = (name) => args[args.indexOf(name) + 1];
const group = "sg-11112222";
assert.equal(process.env.AWS_REGION, "us-east-2");
function save() {
  writeFileSync(file, JSON.stringify(state));
}
if (basename(process.argv[1]) === "curl") {
  assert.equal(args.at(-1), "https://checkip.amazonaws.com");
  state.lookups++;
  save();
  if (fail === "ip") process.exit(22);
  console.log(ip);
  process.exit();
}
state.calls.push(args[1]);
save();
switch (args[1]) {
  case "describe-stack-resource":
    assert.equal(args[0], "cloudformation");
    assert.equal(flag("--stack-name"), "bitaxe-staging-regtest");
    assert.equal(flag("--logical-resource-id"), "Firewall");
    console.log(group);
    break;
  case "describe-security-group-rules":
    assert.equal(flag("--filters"), "Name=group-id,Values=" + group);
    if (fail === "verify" && state.pending) {
      state.pending = false;
      save();
      process.exit(1);
    }
    console.log(JSON.stringify({ SecurityGroupRules: state.rules }));
    break;
  case "authorize-security-group-ingress": {
    assert.equal(flag("--group-id"), group);
    for (const permission of JSON.parse(flag("--ip-permissions"))) {
      const { IpProtocol, FromPort, ToPort, IpRanges } = permission;
      assert.equal(IpProtocol, "tcp");
      assert.equal(FromPort, ToPort);
      assert.equal(IpRanges.length, 1);
      const { CidrIp, Description } = IpRanges[0];
      assert.match(CidrIp, /^192\.0\.2\.\d{1,3}\/32$/);
      assert.ok(
        (Description === "bitaxe-regtest-viewer" ? [443] : [443, 3333, 3334]).includes(FromPort),
      );
      state.rules.push({
        IpProtocol,
        FromPort,
        ToPort,
        CidrIpv4: CidrIp,
        GroupId: group,
        Description,
        IsEgress: false,
        SecurityGroupRuleId: "sgr-" + (++state.seq).toString(16),
      });
    }
    state.pending = true;
    save();
    if (fail === "response-lost" || fail === "cleanup-failed") process.exit(1);
    console.log(fail !== "negative-response");
    break;
  }
  case "revoke-security-group-ingress": {
    assert.equal(flag("--group-id"), group);
    const start = args.indexOf("--security-group-rule-ids") + 1;
    const ids = args.slice(start, args.indexOf("--query"));
    assert.ok(ids.length);
    if (fail === "cleanup-failed" || fail === "revoke") process.exit(1);
    if (fail !== "not-revoked")
      state.rules = state.rules.filter((rule) => !ids.includes(rule.SecurityGroupRuleId));
    save();
    console.log(true);
    break;
  }
  default:
    throw new Error("Unexpected AWS command");
}
