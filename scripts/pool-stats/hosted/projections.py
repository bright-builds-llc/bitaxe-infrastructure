"""Strict projection for the dedicated, unscaled, ordinary regtest harness."""
import json
import math
import re
import time
from pathlib import Path

FIELDS = {"time", "started", "accepted", "difficulty", "best", "lastShare"}
WINDOWS = {"rate", "trend", "shares"}
PROFILE = {"version": 1, "network": "regtest", "profile": "ordinary-solo",
           "initial": "2", "minimum": "1", "maximum": "2"}
SOURCE = {"mode": "ordinary-solo", "network": "regtest"}


def require(ok):
    if not ok:
        raise ValueError("Unexpected ordinary regtest data")


def read(file):
    if not file.exists():
        return None
    require(file.is_file() and not file.is_symlink() and file.stat().st_size < 512 * 1024)
    return json.loads(file.read_bytes())


def uint(value):
    return type(value) is int and 0 <= value < 2**53


def check_windows(row):
    for field in ("rate", "trend"):
        number = row[field]
        require(number is None or (type(number) in (int, float) and math.isfinite(number) and number >= 0))
    require((row["shares"] is None) == (row["trend"] is None))
    require(row["shares"] is None or uint(row["shares"]))


def observe(directory, instance, rows):
    source = read(directory / "ordinary-v1.json")
    if not source:
        return None
    require(set(source) == FIELDS | PROFILE.keys() | {"instance"})
    require(all(source[k] == v for k, v in PROFILE.items()))
    require(re.fullmatch("[a-f0-9]{32}", source["instance"]))
    require(instance is None or source["instance"] == instance)
    for key in ("time", "started", "lastShare"):
        require(uint(source[key]))
    for key in ("accepted", "difficulty", "best"):
        require(re.fullmatch("0|[1-9][0-9]{0,19}", source[key]) and int(source[key]) < 2**64)
    row = {k: source[k] for k in FIELDS}
    require(0 < row["started"] <= row["time"] and row["lastShare"] <= row["time"])
    require(-1000 <= time.time_ns() // 1_000_000 - row["time"] < 35_000)
    count = int(row["accepted"])
    require(count <= 2 and int(row["difficulty"]) == [0, 2, 3][count])
    require((count == 0) == (row["lastShare"] == 0) == (row["best"] == "0"))
    if not rows:
        require(count == 0)
    else:
        last = rows[-1]
        if last == row:
            return None
        require(last["started"] == row["started"] and 10_000 <= row["time"] - last["time"] <= 20_000)
        require(0 <= count - int(last["accepted"]) <= 1)
        require(row["lastShare"] >= last["lastShare"] and int(row["best"]) >= int(last["best"]))
        if row["accepted"] == last["accepted"]:
            require(row["lastShare"] == last["lastShare"] and row["best"] == last["best"])
    return source["instance"], row


def publication(directory: Path, rows):
    """Wait for the local commit marker, then check every field before sending."""
    folder = directory / "collector-regtest/snapshots"
    current = read(folder / "ordinary.json")
    if not current or current["samples"][-1]["time"] != rows[-1]["time"]:
        return None
    require(current == {**SOURCE, "version": 3, "samples": current["samples"]})
    require(len(current["samples"]) == min(241, len(rows)))
    for sample, row in zip(current["samples"], rows[-241:], strict=True):
        require(set(sample) == FIELDS | WINDOWS)
        require(all(sample[k] == row[k] for k in FIELDS))
        check_windows(sample)
    files = {"ordinary.json": current}
    for period in ("1H", "6H", "24H", "7D"):
        name = period + ".json"
        data = read(folder / name)
        require(data == {**SOURCE, "version": 2, "range": period,
                         "generatedAt": rows[-1]["time"], "points": data["points"]})
        require(0 < len(data["points"]) <= 361)
        for point in data["points"]:
            require(set(point) == WINDOWS | {"time", "segment"})
            require(uint(point["time"]) and point["segment"] == rows[0]["time"])
            check_windows(point)
        end = data["points"][-1]
        require(all(end[k] == current["samples"][-1][k] for k in WINDOWS | {"time"}))
        files[name] = data
    return json.dumps(files, separators=(",", ":"), allow_nan=False).encode()
