import unittest
from datetime import datetime

from handler import handle


class StoppedOnly(unittest.TestCase):
    def setUp(self):
        self.env = {
            "HOST": "host",
            "DISK": "disk",
            "BOOT": "2026-12-31T07:00:00+00:00",
            "EXPIRES": "1000",
        }
        self.host = {
            "InstanceId": "host",
            "InstanceType": "r7i.xlarge",
            "LaunchTime": datetime.fromisoformat(self.env["BOOT"]),
            "RootDeviceName": "root",
            "BlockDeviceMappings": [
                {"DeviceName": "root", "Ebs": {"VolumeId": "disk"}}
            ],
            "State": {"Name": "stopped"},
            "StateReason": {"Code": "Client.InstanceInitiatedShutdown"},
            "Tags": [
                {"Key": "BitcoinNetwork", "Value": "mainnet"},
                {"Key": "Project", "Value": "bitaxe-staging"},
            ],
        }
        self.event = {
            "source": "aws.ec2",
            "detail-type": "EC2 Instance State-change Notification",
            "detail": {"state": "stopped", "instance-id": "host"},
        }
        self.actions = []

    def describe_instances(self, InstanceIds):
        self.assertEqual(InstanceIds, ["host"])
        return {"Reservations": [{"Instances": [self.host]}]}

    def modify_instance_attribute(self, **args):
        self.actions.append(args)

    def test_return_only_changes_type(self):
        self.assertEqual(handle(self.event, self, self.env, 500), "restored")
        self.assertEqual(
            self.actions,
            [
                {
                    "InstanceId": "host",
                    "InstanceType": {"Value": "m7i.large"},
                    "DryRun": False,
                }
            ],
        )

    def test_dry_run_cannot_resize(self):
        self.host["State"]["Name"] = "running"
        handle({"check": "dry-run"}, self, self.env, 500)
        self.assertEqual(len(self.actions), 1)
        self.assertTrue(self.actions[0]["DryRun"])

    def test_unsafe_cases_refused(self):
        for key, value in (
            ("InstanceId", "another"),
            ("State", {"Name": "running"}),
            ("StateReason", {"Code": "Client.UserInitiatedShutdown"}),
            ("LaunchTime", datetime(2025, 1, 1)),
            ("Tags", []),
            ("InstanceType", "m7i.large"),
            ("InstanceType", "unknown"),
            (
                "BlockDeviceMappings",
                [{"DeviceName": "root", "Ebs": {"VolumeId": "other"}}],
            ),
        ):
            with self.subTest(key=key):
                prior = self.host[key]
                self.host[key] = value
                handle(self.event, self, self.env, 500)
                self.assertEqual(self.actions, [])
                self.host[key] = prior

    def test_expired(self):
        handle(self.event, self, self.env, 1000)
        self.assertEqual(self.actions, [])

    def test_reject_unrelated_events(self):
        for event in (
            {},
            {"detail-type": "unknown"},
            {
                "source": "aws.ec2",
                "detail-type": "EC2 Instance State-change Notification",
                "detail": {"state": "running", "instance-id": "host"},
            },
        ):
            handle(event, self, self.env, 500)
            self.assertEqual(self.actions, [])
