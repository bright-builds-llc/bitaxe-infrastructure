import json
import unittest

from completion import completion


class CompletionTests(unittest.TestCase):
    def setUp(self):
        self.fields = {
            "first": 1000,
            "last": 1300,
            "blocks": 800,
            "headers": 800,
            "outbound": 10,
            "freeMiB": 140000,
            "progress": 1,
            "stopAt": 2000,
        }

    def marker(self, **changes):
        return (
            "unrelated console log\nPrivateSyncComplete "
            + json.dumps({**self.fields, **changes})
            + "\n"
        )

    def test_approved_summary_only(self):
        self.assertEqual(completion(self.marker(), 2000), self.fields)

    def test_bad_or_unrelated_log(self):
        for data in (
            "",
            self.marker(secret="private"),
            self.marker(stopAt=3000),
            self.marker(blocks=799),
            self.marker(outbound=0),
            self.marker(last=1100),
        ):
            with self.subTest():
                self.assertEqual(
                    completion(data, 2000), {"completionMarker": "unavailable"}
                )
