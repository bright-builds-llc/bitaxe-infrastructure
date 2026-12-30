import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectParked } from "./parked.mjs";

import { sample } from "./sync/inventory.mjs";

test("the parked report excludes host, IAM, disk and DNS identifiers", () => {
    const report = inspectParked(sample());
    assert.deepEqual(report, {
        region: "us-east-2",
        chain: "mainnet",
        state: "stopped",
        instanceType: "m7i.large",
        inboundRules: 0,
        metadataTokensRequired: true,
        encryptedRootGiB: 200,
        deleteOnTermination: true,
        publicNameOrWildcard: false,
    });
});

for (const [issue, change, reason] of [
    ["wrong chain", (x) => (x.stack.Parameters[0].ParameterValue = "regtest"), /stack parameters/],
    ["wrong output", (x) => (x.stack.Outputs[0].OutputValue = "other"), /host binding/],
    ["duplicate host", (x) => x.resources.push(x.resources[2]), /Host/],
    [
        "enabled operator",
        (x) => (x.stack.Parameters[1].ParameterValue = "192.0.2.1/32"),
        /stack parameters/,
    ],
    ["running host", (x) => (x.instance.State.Name = "running"), /parked instance/],
    ["optional token", (x) => (x.instance.MetadataOptions.HttpTokens = "optional"), /metadata/],
    ["wrong instance role", (x) => (x.profile.Roles[0].RoleName = "other"), /profile/],
    ["second interface", (x) => x.instance.NetworkInterfaces.push({}), /interfaces/],
    [
        "unexpected subnet",
        (x) => (x.instance.NetworkInterfaces[0].SubnetId = "other"),
        /network binding/,
    ],
    ["unexpected group", (x) => x.instance.SecurityGroups.push({}), /host group/],
    ["inbound rule", (x) => x.firewall.IpPermissions.push({}), /inbound rules/],
    ["missing rules", (x) => delete x.firewall.IpPermissions, /inbound rules/],
    ["unrelated disk", (x) => (x.disk.VolumeId = "other"), /root binding/],
    ["unencrypted root", (x) => (x.disk.Encrypted = false), /root storage/],
    [
        "unexpected disk lifecycle",
        (x) => (x.disk.Attachments[0].DeleteOnTermination = false),
        /disk lifecycle/,
    ],
    ["ambiguous zone", (x) => x.zones.push(x.zones[0]), /public zone/],
    ["empty inventory", (x) => (x.records = []), /wildcard/],
    ...["MAINNET", "*", "\\052"].map((label) => [
        "published " + label,
        (x) => x.records.push({ Name: label + ".bitaxe.brightbuildsllc.us." }),
        /wildcard/,
    ]),
]) {
    test("reject " + issue, () => {
        // Arrange
        const input = sample();
        change(input);
        // Act
        const inspect = () => inspectParked(input);
        // Assert
        assert.throws(inspect, reason);
    });
}
