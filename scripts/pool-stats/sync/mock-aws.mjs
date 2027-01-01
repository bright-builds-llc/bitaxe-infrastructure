#!/usr/bin/env node
// Test double. No AWS SDK, OS commands, credentials, or network calls.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { sample } from "./inventory.mjs";
import assert from "node:assert/strict";

const [service, action, ...params] = process.argv.slice(2);
const name = service + " " + action;
const { stack, resources, instance, firewall, disk, profile, zones, records } = sample();
const id = instance.InstanceId;
const output = (data) => console.log(JSON.stringify(data));
const arg = (key) => params[params.indexOf(key) + 1];
const state = existsSync("state") ? readFileSync("state", "utf8") : "stopped";
instance.State.Name = state;
appendFileSync("events", name + "\n");
const lookup = {
    "cloudformation describe-stacks": { Stacks: [stack] },
    "cloudformation list-stack-resources": { StackResourceSummaries: resources },
    "ec2 describe-instances": { Reservations: [{ Instances: [instance] }] },
    "ec2 describe-security-groups": { SecurityGroups: [firewall] },
    "ec2 describe-volumes": { Volumes: [disk] },
    "ec2 describe-instance-attribute": {
        InstanceId: id,
        InstanceInitiatedShutdownBehavior: { Value: process.env.SHUTDOWN || "stop" },
    },
    "iam get-instance-profile": { InstanceProfile: profile },
    "route53 list-hosted-zones-by-name": {
        HostedZones: zones.map((z) => ({ ...z, Id: "private-zone" })),
    },
    "route53 list-resource-record-sets": { ResourceRecordSets: records },
    "ssm describe-instance-information": {
        InstanceInformationList: [{ InstanceId: id, PingStatus: "Online" }],
    },
    "budgets describe-budget": {
        Budget: {
            BudgetName: "bitaxe-staging",
            BudgetType: "COST",
            TimeUnit: "MONTHLY",
            BudgetLimit: { Amount: "150", Unit: "USD" },
            CostFilters: { TagKeyValue: ["user:Project$bitaxe-staging"] },
        },
    },
    "budgets describe-notifications-for-budget": {
        Notifications: [50, 80, 100].map((Threshold) => ({
            NotificationType: "ACTUAL",
            ComparisonOperator: "GREATER_THAN",
            Threshold,
        })),
    },
    "budgets describe-subscribers-for-notification": {
        Subscribers: [{ SubscriptionType: "EMAIL", Address: "private@example.invalid" }],
    },
};
if (Object.hasOwn(lookup, name)) output(lookup[name]);
else if (name === "ce list-cost-allocation-tags") console.log("Active");
else if (name === "sts get-caller-identity") console.log("000000000000");
else if (["ec2 start-instances", "ec2 stop-instances"].includes(name)) {
    assert.equal(arg("--instance-ids"), id);
    const start = action === "start-instances";
    writeFileSync("state", start ? "running" : "stopped");
    output({
        [start ? "StartingInstances" : "StoppingInstances"]: [
            { InstanceId: id, PreviousState: { Name: state } },
        ],
    });
} else if (name === "ssm send-command") {
    assert.equal(arg("--instance-ids"), id);
    assert.equal(arg("--document-name"), "AWS-RunShellScript");
    const script = JSON.parse(arg("--parameters")).commands[0];
    const command = script.match(/' sync-core (start 3|status|monitor|protect 1798917069|stop) <</);
    assert.ok(command);
    writeFileSync("command", command[1]);
    output({ Command: { CommandId: "private-command" } });
} else if (name === "ssm list-command-invocations") {
    assert.equal(arg("--instance-id"), id);
    const action = readFileSync("command", "utf8");
    const info =
        action === "protect 1798917069"
            ? { protected: true, stopAt: 1798917069 }
            : action === "stop"
              ? { stopped: true }
              : {
                    chain: "main",
                    blocks: 1,
                    headers: 10,
                    initialDownload: true,
                    progress: 0.1,
                    tipTime: 10,
                    outbound: 3,
                    freeMiB: 120000,
                    observedAt: 20,
                    stopAt: 1798917069,
                    preHeaders: 0,
                    storedBytes: 1,
                    receivedBytes: 2,
                    sentBytes: 3,
                };
    output({
        CommandInvocations: [
            {
                CommandId: "private-command",
                InstanceId: id,
                Status: "Success",
                CommandPlugins: [{ Output: JSON.stringify(info) }],
            },
        ],
    });
} else throw Error("Unexpected cloud operation");
