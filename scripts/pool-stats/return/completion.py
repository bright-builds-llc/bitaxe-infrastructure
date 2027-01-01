"""Read only the bounded numeric completion marker from the EC2 console."""

import json
import re
import sys


def completion(output, deadline):
    keys = {
        "first",
        "last",
        "blocks",
        "headers",
        "outbound",
        "freeMiB",
        "progress",
        "stopAt",
    }
    for match in reversed(
        re.findall(r"PrivateSyncComplete (\{[^{}\r\n]{1,400}\})", output)
    ):
        try:
            item = json.loads(match)
        except json.JSONDecodeError:
            continue
        if set(item) != keys or not all(
            type(x) in (int, float) and x >= 0 for x in item.values()
        ):
            continue
        if (
            item["stopAt"] == deadline
            and deadline - 72 * 3600 <= item["first"] < item["last"] <= deadline
            and item["blocks"] == item["headers"] > 0
            and item["outbound"] > 0
            and 0.999 <= item["progress"] <= 1
            and 240 <= item["last"] - item["first"] <= 480
        ):
            return item
    return {"completionMarker": "unavailable"}


if __name__ == "__main__":
    print(
        json.dumps(
            completion(json.load(sys.stdin).get("Output") or "", int(sys.argv[1]))
        )
    )
