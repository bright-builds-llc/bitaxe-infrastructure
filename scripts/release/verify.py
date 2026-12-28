#!/usr/bin/env python3
"""Compare an offline private-regtest release against a separately reviewed manifest."""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tomllib
from pathlib import Path

REPOS = {
    "bitaxe-infrastructure": ["scripts/staging/build-gate", "scripts/staging/build-pool",
                              "scripts/staging/prepare", "scripts/preflight/profiles.mjs"],
    "bitaxe-turnstile-system": ["Cargo.lock", "bun.lock", "conformance/bwg-0.1/subscription-renewal-v1.json"],
    "bitaxe-worker-management": ["bun.lock", "src/schema.sql", "relay.proto"],
    "bitaxe-esp-miner-c": ["sdkconfig.defaults"],
    "hydrapool-p1-port": ["Cargo.toml", "Cargo.lock"],
    "p2poolv2-p1-port": ["Cargo.lock"],
}
ARCHIVE = {
    "esp-miner.bin", "esp-miner.elf", "bootloader/bootloader.bin", "partition_table/partition-table.bin",
    "dependencies.lock", "THIRD_PARTY_NOTICES.txt", "COMMIT", "IDF_VERSION", "NODE_VERSION",
    "public-trust/trust.json", "public-trust/capability-601.json", "public-trust/capability-205.json",
    "SOURCE.txt", "sdkconfig",
}
GATE = "bitaxe-turnstile-system"
MANAGEMENT = "bitaxe-worker-management"
POOL = "hydrapool-p1-port"
BROWSER = {"reference-account-page-entry.js", "signup-bridge.js"}
POLICY = {
    "protected_action_type": "subscription_renewal", "expected_hashes": str(2**46),
    "challenge_ttl_seconds": 900, "pass_ttl_seconds": 120, "service_days": 30, "grace_days": 7,
    "selected_destination_basis_points": 9790, "service_fee_basis_points": 210, "pool_fee_basis_points": 0,
}


class Mismatch(ValueError):
    """The material supplied by the operator does not match the candidate."""


def require(ok, item):
    if not ok:
        raise Mismatch(item)


def unique(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), "duplicate JSON key")
    return result


def read_json(file):
    return json.loads(file.read_bytes(), object_pairs_hook=unique)


def git(root, *args):
    return subprocess.check_output(
        ["git", "--no-optional-locks", "-C", root, *args], text=True, stderr=subprocess.DEVNULL
    ).strip()


def digest(file):
    require(file.is_file() and not file.is_symlink(), "missing or linked file: " + file.name)
    with file.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def check_files(root, pins, required):
    require(set(pins) == required, "file inventory: " + root.name)
    for rel in sorted(required):
        path = root / rel
        require(path.resolve().is_relative_to(root.resolve()), "file outside root")
        require(digest(path) == pins[rel], "digest: " + rel)


def check_sources(workspace, sources):
    require(set(sources) == set(REPOS), "six source checkouts required")
    for name, paths in REPOS.items():
        root = workspace / name
        pin = sources[name]
        require(Path(git(root, "rev-parse", "--show-toplevel")).resolve() == root.resolve(), "checkout: " + name)
        require(git(root, "rev-parse", "HEAD") == pin["commit"], "revision: " + name)
        require(not git(root, "status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=none"),
                "unclean checkout: " + name)
        check_files(root, pin["files"], set(paths))


def check_pool(root, expected):
    """Both the declared revision and Cargo's resolution must name the same fork."""
    repo = "https://github.com/bright-builds-llc/p2poolv2"
    deps = tomllib.loads((root / "Cargo.toml").read_text())["dependencies"]
    locked = tomllib.loads((root / "Cargo.lock").read_text())["package"]
    direct = {"p2poolv2_api", "p2poolv2_cli", "p2poolv2_lib", "bitcoindrpc"}
    for name in direct:
        spec = deps[name]
        require(spec.get("git") == repo and spec.get("rev") == expected and spec.get("package", name) == name,
                "pool dependency: " + name)
    required = direct | {"p2poolv2_config", "p2poolv2_wallet"}
    selected = [p for p in locked if p["name"] in required or p["name"].startswith("p2poolv2_")]
    require(len(selected) == len(required) and {p["name"] for p in selected} == required,
            "incomplete or ambiguous pool lock")
    require(all(p.get("source") == f"git+{repo}?rev={expected}#{expected}" for p in selected),
            "pool lock resolution")


def check_staging(workspace, manifest):
    pins = manifest["sources"]
    scripts = workspace / "bitaxe-infrastructure/scripts/staging"
    old_pool = manifest["stagedPoolCommit"]
    require(re.fullmatch("[0-9a-f]{40}", old_pool), "invalid staged pool commit")
    for script, revision in [("build-gate", pins[GATE]["commit"]), ("prepare", pins[MANAGEMENT]["commit"]),
                             ("build-pool", old_pool)]:
        found = re.findall("^revision=(.*)$", (scripts / script).read_text(), re.M)
        require(found == [revision], "staging pin: " + script)
    changes = git(workspace / POOL, "diff", "--name-only", old_pool, "HEAD", "--").splitlines()
    allowed = {".github/workflows/solo-regtest.yml", "scripts/p1/README.md", "scripts/p1/regtest.sh"}
    require(set(changes) <= allowed, "deployed pool differs outside test harness")
    check_pool(workspace / POOL, pins["p2poolv2-p1-port"]["commit"])
    vector = read_json(workspace / GATE / REPOS[GATE][-1])
    require({key: vector[key] for key in POLICY} == POLICY, "renewal policy")
    require(vector["request"]["policyId"] == "subscription_renewal_v1"
            and vector["request"]["environment"] == "regtest", "action or environment")
    for role, tree in manifest["migrationTrees"].items():
        require(git(workspace / GATE, "rev-parse", "HEAD:migrations/" + role) == tree, "migration: " + role)


def check_archive(root, manifest):
    require(digest(root / "SHA256SUMS") == manifest["firmwareInventorySha256"], "firmware inventory")
    pins = {}
    for line in (root / "SHA256SUMS").read_text().splitlines():
        checksum, path = line.split("  ", 1)
        require(path not in pins, "duplicate archive entry")
        pins[path] = checksum
    actual = {f.relative_to(root).as_posix() for f in root.rglob("*") if f.is_file() or f.is_symlink()}
    require(actual == ARCHIVE | {"SHA256SUMS"}, "unexpected firmware files")
    check_files(root, pins, ARCHIVE)
    require((root / "COMMIT").read_text().strip() == manifest["sources"]["bitaxe-esp-miner-c"]["commit"],
            "firmware source")
    with (root / "esp-miner.bin").open("rb") as image:
        header = image.read(208)
    require(header[176:208].hex() == pins["esp-miner.elf"], "firmware ELF binding")


def check_web(workspace, manifest):
    web = workspace / GATE / "dist/reference-page"
    require({f.name for f in web.iterdir()} == BROWSER, "Gate web inventory")
    check_files(web, manifest["gateWeb"], BROWSER)
    dist = workspace / MANAGEMENT / "dist"
    require(not any(p.is_symlink() for p in dist.rglob("*")), "linked dashboard asset")
    files = {p.relative_to(dist).as_posix() for p in dist.rglob("*") if p.is_file()}
    require("index.html" in files and any(p.endswith(".js") for p in files), "dashboard missing")
    check_files(dist, manifest["managementWeb"], files)
    build = manifest["build"]
    for value in [build["managementBuildRevision"], build["managementBuildTime"]]:
        require(any(value.encode() in (dist / f).read_bytes() for f in files if f.endswith(".js")),
                "dashboard build metadata")


def validate_runtime(item, browser_digest):
    """Reject an incomplete inventory even when both input files omit the same role."""
    require(set(item) == {"network", "images", "binaries", "gateBrowser", "managementBrowser",
                          "basisPoints", "mail", "renewalStarts", "enforcement"}, "runtime fields")
    require(item["network"] == "regtest" and item["basisPoints"] == 210 and item["mail"] == "local"
            and item["renewalStarts"] is False and item["enforcement"] is False, "runtime policy")
    require(set(item["images"]) == {"gate", "management", "pool"}, "image roles")
    require(set(item["binaries"]) == {"gate-authority", "pool-adapter", "reference-service"}, "binary roles")
    for value in [*item["images"].values(), *item["binaries"].values(), item["managementBrowser"], item["gateBrowser"]]:
        require(re.fullmatch("[0-9a-f]{64}", value), "runtime SHA256")
    require(item["gateBrowser"] == browser_digest, "browser mismatch between builds")


def verify(manifest, workspace, archive, runtime=None):
    """Validate fixed input locations, never executing commands from the manifest."""
    require(manifest["format"] == "bitaxe-m4-private-v1" and manifest["network"] == "regtest"
            and manifest["distribution"] is False and manifest["externalAdmission"] is False, "private scope")
    require(set(manifest["migrationTrees"]) == {"gate_authority", "pool_adapter", "relying_service"},
            "missing migration set")
    validate_runtime(manifest["linux"], manifest["gateWeb"]["reference-account-page-entry.js"])
    require(manifest["build"]["managementBuildRevision"] == manifest["sources"][MANAGEMENT]["commit"],
            "management build pin")
    check_sources(workspace, manifest["sources"])
    check_staging(workspace, manifest)
    check_archive(archive, manifest)
    check_web(workspace, manifest)
    if runtime is not None:
        validate_runtime(runtime, manifest["gateWeb"]["reference-account-page-entry.js"])
        require(runtime == manifest["linux"], "runtime inventory")
    return {"sources": len(REPOS), "firmwareFiles": len(ARCHIVE), "browser": "matched",
            "runtime": "matched" if runtime is not None else "unchecked", "externalAdmission": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("manifest", "workspace", "archive"):
        parser.add_argument(name, type=Path)
    parser.add_argument("--runtime", type=Path, help="Fresh, operator-collected Linux inventory")
    args = parser.parse_args()
    if any(name in os.environ for name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE")):
        sys.exit("Refused: run outside a Git environment override")
    try:
        runtime = read_json(args.runtime) if args.runtime else None
        require(not args.runtime or isinstance(runtime, dict), "invalid runtime inventory")
        result = verify(read_json(args.manifest), args.workspace, args.archive, runtime)
    except Mismatch as error:
        sys.exit("Refused: " + str(error))
    except (OSError, KeyError, TypeError, ValueError, AttributeError, subprocess.CalledProcessError) as error:
        sys.exit("Refused: missing or malformed evidence (" + type(error).__name__ + ")")
    print(json.dumps(result))


if __name__ == "__main__":
    main()
