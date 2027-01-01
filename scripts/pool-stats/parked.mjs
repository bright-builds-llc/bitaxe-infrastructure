// Read-only inspection of the stopped mainnet staging stack. No SSM commands,
// DNS publication, instance start or wallet access belongs in this path.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const stackName = "bitaxe-staging-mainnet";
const zoneName = "bitaxe.brightbuildsllc.us.";
const region = "us-east-2";

class CheckFailed extends Error {}

function requireCheck(ok, label) {
    if (!ok) throw new CheckFailed(label);
}

function one(rows, label) {
    requireCheck(Array.isArray(rows) && rows.length === 1 && rows[0], label);
    return rows[0];
}

function named(rows, key, field, name) {
    const value = one(
        rows?.filter((r) => r[key] === name),
        name,
    )[field];
    requireCheck(typeof value === "string" && value.length, name);
    return value;
}

function stackIds(stack, resources) {
    const param = (name) => named(stack.Parameters, "ParameterKey", "ParameterValue", name);
    requireCheck(
        stack.StackName === stackName &&
            ["CREATE_COMPLETE", "UPDATE_COMPLETE"].includes(stack.StackStatus),
        "stack",
    );
    requireCheck(named(stack.Tags, "Key", "Value", "Project") === "bitaxe-staging", "project");
    requireCheck(
        param("Chain") === "mainnet" && param("OperatorCIDR") === "disabled",
        "stack parameters",
    );
    const ids = {};
    for (const name of ["Network", "Subnet", "Firewall", "Host", "Profile", "Role"]) {
        const resource = one(
            resources?.filter((r) => r.LogicalResourceId === name),
            name,
        );
        requireCheck(
            ["CREATE_COMPLETE", "UPDATE_COMPLETE"].includes(resource.ResourceStatus) &&
                typeof resource.PhysicalResourceId === "string" &&
                resource.PhysicalResourceId.length > 0,
            name,
        );
        ids[name] = resource.PhysicalResourceId;
    }
    requireCheck(
        named(stack.Outputs, "OutputKey", "OutputValue", "HostId") === ids.Host,
        "host binding",
    );
    return ids;
}

/** Reject any drift from the closed, encrypted mainnet staging baseline. */
export function inspectParked(input) {
    return inspectHost(input, "stopped");
}

function inspectHost(
    { stack, resources, instance, firewall, disk, profile, zones, records },
    expectedState,
    expectedType = "m7i.large",
) {
    const ids = stackIds(stack, resources);
    const tag = (name) => named(instance.Tags, "Key", "Value", name);
    requireCheck(
        instance.InstanceId === ids.Host &&
            tag("Project") === "bitaxe-staging" &&
            tag("BitcoinNetwork") === "mainnet" &&
            ["m7i.large", "r7i.xlarge"].includes(expectedType) &&
            instance.InstanceType === expectedType,
        "host identity",
    );
    requireCheck(
        instance.State?.Name === expectedState &&
            !instance.KeyName &&
            (expectedState === "running" || !instance.PublicIpAddress),
        expectedState === "running" ? "running instance" : "parked instance",
    );
    requireCheck(
        instance.MetadataOptions?.HttpTokens === "required" &&
            instance.MetadataOptions.HttpPutResponseHopLimit === 1,
        "metadata",
    );
    requireCheck(
        profile.InstanceProfileName === ids.Profile &&
            profile.Arn &&
            instance.IamInstanceProfile?.Arn === profile.Arn &&
            one(profile.Roles, "profile roles").RoleName === ids.Role,
        "instance profile",
    );
    const nic = one(instance.NetworkInterfaces, "interfaces");
    requireCheck(
        [instance, nic].every(
            (item) => item.VpcId === ids.Network && item.SubnetId === ids.Subnet,
        ) &&
            one(nic.Groups, "interface group").GroupId === ids.Firewall &&
            one(instance.SecurityGroups, "host group").GroupId === ids.Firewall,
        "network binding",
    );
    requireCheck(
        firewall.GroupId === ids.Firewall &&
            firewall.VpcId === ids.Network &&
            Array.isArray(firewall.IpPermissions) &&
            firewall.IpPermissions.length === 0,
        "inbound rules",
    );
    const root = one(instance.BlockDeviceMappings, "block devices");
    const attachment = one(disk.Attachments, "attachments");
    requireCheck(
        instance.RootDeviceName === "/dev/sda1" &&
            root.DeviceName === instance.RootDeviceName &&
            attachment.Device === root.DeviceName &&
            attachment.InstanceId === ids.Host &&
            attachment.State === "attached" &&
            disk.State === "in-use" &&
            disk.VolumeId &&
            disk.VolumeId === root.Ebs?.VolumeId,
        "root binding",
    );
    requireCheck(
        disk.Encrypted === true && disk.VolumeType === "gp3" && disk.Size === 200,
        "root storage",
    );
    requireCheck(
        attachment.DeleteOnTermination === true && root.Ebs.DeleteOnTermination === true,
        "disk lifecycle",
    );
    const zone = one(zones, "public zone");
    requireCheck(zone.Name === zoneName && zone.Config?.PrivateZone === false, "public zone");
    const names = ["mainnet.", "*.", "\\052."].map((prefix) => prefix + zoneName);
    requireCheck(
        Array.isArray(records) &&
            records.length &&
            records.every(
                (r) => typeof r.Name === "string" && !names.includes(r.Name.toLowerCase()),
            ),
        "published host or wildcard",
    );
    return {
        region,
        chain: "mainnet",
        state: expectedState,
        instanceType: instance.InstanceType,
        inboundRules: 0,
        metadataTokensRequired: true,
        encryptedRootGiB: disk.Size,
        deleteOnTermination: attachment.DeleteOnTermination,
        publicNameOrWildcard: false,
    };
}

/** Keep command output and operator identifiers private, including on failure. */
export function aws(service, action, ...args) {
    const response = spawnSync(
        "aws",
        [service, action, ...args, "--region", region, "--output", "json"],
        { encoding: "utf8", timeout: 45000, env: { ...process.env, AWS_PAGER: "" } },
    );
    requireCheck(response.status === 0, service + " " + action);
    if (service === "ec2" && action === "modify-instance-attribute" && !response.stdout.trim())
        return;
    return JSON.parse(response.stdout);
}

/** Resolve the selected host afresh without exposing it in the public report. */
export function checkedHost(expectedState, maybeType) {
    requireCheck(["stopped", "running"].includes(expectedState), "unexpected state");
    const stack = one(
        aws("cloudformation", "describe-stacks", "--stack-name", stackName).Stacks,
        "stack",
    );
    const resources = aws(
        "cloudformation",
        "list-stack-resources",
        "--stack-name",
        stackName,
    ).StackResourceSummaries;
    const ids = stackIds(stack, resources);
    const instance = one(
        aws("ec2", "describe-instances", "--instance-ids", ids.Host).Reservations.flatMap(
            (r) => r.Instances,
        ),
        "instance",
    );
    const firewall = one(
        aws("ec2", "describe-security-groups", "--group-ids", ids.Firewall).SecurityGroups,
        "firewall",
    );
    const disk = one(
        aws(
            "ec2",
            "describe-volumes",
            "--filters",
            "Name=attachment.instance-id,Values=" + ids.Host,
        ).Volumes,
        "disk",
    );
    const profile = aws(
        "iam",
        "get-instance-profile",
        "--instance-profile-name",
        ids.Profile,
    ).InstanceProfile;
    const zones = aws(
        "route53",
        "list-hosted-zones-by-name",
        "--dns-name",
        zoneName,
    ).HostedZones.filter((z) => z.Name === zoneName && z.Config.PrivateZone === false);
    const records = aws(
        "route53",
        "list-resource-record-sets",
        "--hosted-zone-id",
        one(zones, "public zone").Id,
    ).ResourceRecordSets;
    const report = inspectHost(
        { stack, resources, instance, firewall, disk, profile, zones, records },
        expectedState,
        maybeType ?? (expectedState === "running" ? instance.InstanceType : "m7i.large"),
    );
    const shutdown = aws(
        "ec2",
        "describe-instance-attribute",
        "--instance-id",
        ids.Host,
        "--attribute",
        "instanceInitiatedShutdownBehavior",
    );
    requireCheck(
        shutdown.InstanceId === ids.Host &&
            shutdown.InstanceInitiatedShutdownBehavior?.Value === "stop",
        "guest shutdown behavior",
    );
    return { id: ids.Host, diskId: disk.VolumeId, report: { ...report, guestShutdown: "stop" } };
}

/** Check the account's existing tagged alerts before starting a paid window. */
export function checkBudget() {
    const budget = spawnSync(
        fileURLToPath(new URL("../staging/budget", import.meta.url)),
        ["check"],
        {
            env: {
                ...process.env,
                AWS_REGION: region,
                AWS_DEFAULT_REGION: region,
                AWS_PAGER: "",
            },
            timeout: 90000,
        },
    );
    requireCheck(budget.status === 0, "budget alerts");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        requireCheck(process.argv.length === 2, "unexpected arguments");
        checkBudget();
        console.log(
            JSON.stringify({
                ...checkedHost("stopped").report,
                budgetAlertsVerified: true,
                checkedAt: new Date().toISOString(),
            }),
        );
    } catch (error) {
        // SDK output and malformed inventory can contain identifiers and private values.
        console.error(
            "Mainnet preflight failed at " +
                (error instanceof CheckFailed ? error.message : "inventory parsing"),
        );
        process.exitCode = 1;
    }
}
