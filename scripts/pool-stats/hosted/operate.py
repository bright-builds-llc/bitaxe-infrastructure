"""Bounded AWS regtest producer. No pool process receives access to IMDS or S3."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import time

from botocore.exceptions import ClientError
from control import bucket, optional_input, report, s3
from projections import SOURCE, observe, publication, require


capacity = None


def phase(stage):
    Path("phase").write_text(stage)


def upload(body):
    # Force a new connection at the publication boundary. The initial hosted
    # run kept writing on a warm S3 connection after a fresh write was denied.
    s3.close()
    try:
        s3.put_object(Bucket=bucket, Key="stats/pool.json", Body=body,
                      ContentType="application/json", CacheControl="max-age=0,s-maxage=3")
        return True
    except ClientError as err:
        if err.response["Error"]["Code"] == "AccessDenied":
            return False
        raise


def save(stage, rows, receipts, proof=None):
    payload = {**SOURCE, "stage": stage, "rows": rows, "receipts": receipts, "proof": proof, "capacity": capacity}
    s3.put_object(Bucket=bucket, Key="proof/report.json", Body=json.dumps(payload).encode(),
                  CacheControl="no-store", ContentType="application/json")


def prepare(stage):
    base = Path("/opt/pool") / stage
    base.mkdir(mode=0o700)
    shutil.copytree("/opt/pool/build/scripts", base / "scripts")
    shutil.copytree("gate", base / "gate")
    shutil.copy("session", base / "scripts/p1/session")
    (base / "bin").mkdir()
    shutil.copy("local-core", base / "bin/curl")
    (base / "bin/curl").chmod(0o700)
    shutil.copy("linux-digest.h", base / "bin/linux-digest.h")
    shutil.copy("fixture-cc", base / "bin/cc")
    (base / "bin/cc").chmod(0o700)
    subprocess.run(["chown", "-R", "pool:pool", base], check=True)
    return base


def read_proof(log):
    lines = log.read_text().splitlines()
    require(not any("statistics delayed" in line for line in lines))
    match, = (json.loads(line) for line in lines if line.startswith('{"network"'))
    require(type(match["elapsedSeconds"]) is int and 240 < match["elapsedSeconds"] <= 1800)
    require(match == {"network": "regtest", "sessions": 1, "assignments": [2, 1],
                      "elapsedSeconds": match["elapsedSeconds"], "heights": [133, 134],
                      "accepted": [0, 1, 2], "work": [0, 2, 3]})
    return match


def record_failure(stage):
    # Emit only known categories. Never send process logs, arguments or RPC output.
    log = Path(stage + ".log").read_text(errors="replace")
    categories = {
        "started": "Starting isolated",
        "collecting": "Ordinary solo statistics ready",
        "difficultyTwo": "job at difficulty 2",
        "retargeted": "Pool retargeted",
        "difficultyOne": "job at difficulty 1",
        "timeout": "Timed out",
        "permission": "Permission denied",
        "worker": "P1 failed during",
        "startup": "Regtest failed while",
        "network": "unshare failed",
        "missingFile": "No such file",
    }
    flags = {name: marker in log for name, marker in categories.items()}
    s3.put_object(Bucket=bucket, Key="proof/report.json",
                  Body=json.dumps({"stage": stage, "failure": flags}).encode())


def collect(stage, base, process):
    directory = base / "target/ordinary-regtest"
    rows, receipts = [], []
    instance = None
    denied = 0
    restarted_at = None
    deadline = time.monotonic() + (2100 if stage == "outage" else 3900)
    while time.monotonic() < deadline:
        phase(stage + "-observe")
        if process.poll() is not None:
            record_failure(stage)
            raise RuntimeError("Isolated harness stopped")
        sample = observe(directory, instance, rows)
        if not sample:
            time.sleep(0.5)
            continue
        instance, row = sample
        rows.append(row)
        phase(stage + "-project")
        for _ in range(42):
            body = publication(directory, rows)
            if body:
                break
            time.sleep(0.25)
        require(body)
        phase(stage + "-upload")
        published = upload(body)
        now = time.time_ns() // 1_000_000
        receipt = {"source": row["time"], "at": now, "monotonic": time.monotonic_ns() // 1_000_000,
                   "sha256": hashlib.sha256(body).hexdigest(), "published": published}
        require(now - row["time"] < 35_000)
        if receipts:
            require(0 < receipt["monotonic"] - receipts[-1]["monotonic"] < 35_000)
        receipts.append(receipt)
        if not published:
            require(stage == "outage" and receipts[0]["published"])
            denied += 1
        if stage == "outage" and row["accepted"] == "2":
            if not (base / "restart").exists():
                require(not published and denied >= 2)
                (base / "restart").touch()
            if (base / "restarted").exists() and not restarted_at:
                restarted_at = len(rows)
        phase(stage + "-report")
        save(stage, rows, receipts)
        report(stage, count=len(rows), accepted=row["accepted"], denied=denied, published=published,
               restartedAt=restarted_at, elapsed=row["time"] - rows[0]["time"])
        if stage == "outage" and restarted_at and published:
            require(len(rows) > restarted_at)
            require(next(r for r in receipts if not r["published"])["at"] <
                    next(r for r in rows if r["accepted"] == "1")["lastShare"])
            break
        if stage == "hour" and len(rows) >= 243:
            require(row["time"] - rows[0]["time"] >= 3_600_000)
            require(receipt["monotonic"] - receipts[0]["monotonic"] >= 3_600_000)
            break
    else:
        raise TimeoutError("Session exceeded its time limit")
    require(rows[-1]["accepted"] == "2")
    phase(stage + "-close")
    (base / "finish").touch()
    require(process.wait(timeout=60) == 0)
    return rows, receipts


def run(stage):
    phase(stage + "-prepare")
    report("starting-" + stage)
    base = prepare(stage)
    log = Path(stage + ".log")
    with log.open("xb") as dest:
        process = subprocess.Popen(["unshare", "--net", "bash", "isolate", str(base)],
                                   stdout=dest, stderr=dest, start_new_session=True)
        try:
            rows, receipts = collect(stage, base, process)
        finally:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGTERM)
                process.wait(timeout=45)
    save(stage, rows, receipts, read_proof(log))
    report(stage + "-complete", count=len(rows), accepted=rows[-1]["accepted"],
           denied=sum(not r["published"] for r in receipts))


if __name__ == "__main__":
    phase("digest-check")
    subprocess.run(["cc", "check-digest.c", "-o", "check-digest", "-lcrypto", "-lnettle"], check=True)
    subprocess.run(["./check-digest"], check=True)
    phase("capacity")
    report("capacity")
    destination = Path("/opt/pool/capacity")
    destination.mkdir()
    shutil.copy("capacity.mjs", destination)
    subprocess.run(["chown", "-R", "pool:pool", destination], check=True)
    capacity = json.loads(subprocess.check_output(
        ["unshare", "--net", "runuser", "-u", "pool", "--", "node", "capacity.mjs",
         "/opt/pool/build/scripts/stats", "."], cwd=destination, timeout=420))
    require(capacity["retained"] == 40321 and capacity["maxMs"] < 15000)
    run("outage")
    phase("wait-hour")
    for attempt in range(360):
        if optional_input("command") == b"hour":
            break
        time.sleep(5)
    else:
        raise TimeoutError("No hour requested")
    run("hour")
