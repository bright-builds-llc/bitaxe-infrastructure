"""Private host bootstrap with a bounded wait for an operator-provided rehearsal."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import time

import boto3
from botocore.exceptions import ClientError

s3 = boto3.client("s3")
bucket = os.environ["BUCKET"]


def report(stage, **fields):
    s3.put_object(Bucket=bucket, Key="proof/status.json",
                  Body=json.dumps({"stage": stage, **fields}).encode(),
                  CacheControl="no-store", ContentType="application/json")


def optional_input(name):
    try:
        return s3.get_object(Bucket=bucket, Key="input/" + name)["Body"].read()
    except ClientError as error:
        # A missing key also returns 403 for this writer without ListBucket.
        if error.response["ResponseMetadata"]["HTTPStatusCode"] in (403, 404):
            return None
        raise


def main():
    report("dependencies")
    subprocess.run(["bash", "build"], check=True)
    digest = hashlib.sha256(Path("/opt/pool/build/target/debug/hydrapool").read_bytes()).hexdigest()
    report("ready", binarySha256=digest)
    for _ in range(720):
        archive = optional_input("operate.tgz")
        if archive:
            Path("operate.tgz").write_bytes(archive)
            subprocess.run(["tar", "xzf", "operate.tgz"], check=True)
            subprocess.run(["python3", "operate.py"], check=True)
            return
        time.sleep(5)
    raise TimeoutError("No operator start")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        report("failed", phase=Path("phase").read_text().strip() if Path("phase").exists() else "dependencies",
               error=type(error).__name__)
        raise
