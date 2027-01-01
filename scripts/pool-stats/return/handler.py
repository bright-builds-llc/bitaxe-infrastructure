"""Single-window EC2 type return. No power operations, disk writes or log output."""

import os
import time
from datetime import datetime


def handle(event, ec2, env, now):
    host = env["HOST"]
    if now >= int(env["EXPIRES"]):
        return "expired"
    probe = event == {"check": "dry-run"}
    if not probe:
        detail = event.get("detail", {})
        if not (
            event.get("source") == "aws.ec2"
            and event.get("detail-type") == "EC2 Instance State-change Notification"
            and detail.get("instance-id") == host
            and detail.get("state") == "stopped"
        ):
            return "unrelated"
    result = ec2.describe_instances(InstanceIds=[host])
    (reservation,) = result["Reservations"]
    (instance,) = reservation["Instances"]
    (device,) = instance["BlockDeviceMappings"]
    tags = {item["Key"]: item["Value"] for item in instance["Tags"]}
    if (
        instance["InstanceId"] != host
        or device["Ebs"]["VolumeId"] != env["DISK"]
        or device["DeviceName"] != instance["RootDeviceName"]
        or instance["LaunchTime"] != datetime.fromisoformat(env["BOOT"])
        or tags.get("BitcoinNetwork") != "mainnet"
        or tags.get("Project") != "bitaxe-staging"
    ):
        return "mismatch"
    if instance["InstanceType"] == "m7i.large":
        return "already restored"
    if instance["InstanceType"] != "r7i.xlarge":
        return "unexpected type"
    if not probe:
        if instance["State"]["Name"] != "stopped":
            return "still active"
        if (
            instance.get("StateReason", {}).get("Code")
            != "Client.InstanceInitiatedShutdown"
        ):
            return "not a guest shutdown"
    ec2.modify_instance_attribute(
        InstanceId=host, InstanceType={"Value": "m7i.large"}, DryRun=probe
    )
    return "restored" if not probe else "unexpected dry run response"


def handler(event, context):
    import boto3
    from botocore.exceptions import ClientError

    try:
        return handle(event, boto3.client("ec2"), os.environ, time.time())
    except ClientError as error:
        code = error.response["Error"]["Code"]
        if event == {"check": "dry-run"} and code == "DryRunOperation":
            return "dry run authorized"
        if event == {"check": "dry-run"}:
            return "check failed " + code
        raise
