"""Make a deterministic, allowlisted regtest exercise bundle. Never collect a directory."""
import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path
import tarfile

ROOT = Path(__file__).resolve().parents[2]
PUBLIC = {
    "trust/trust.json": "2253cbe47e67236471386ce6204cbff6f2ae15e43799f93c8fb14d892e2c030a",
    "trust/capability-601.json": "a83e6c310f993d498f26a37614577b05c176f96c59abdcb733577862d9830637",
    "trust/capability-205.json": "dddf84bf95f16df3c66d58e6b5544f3480e1162a93a7a206cb30248f483ce10c",
    "page.json": "0ae23894730b3b52f3ed8d8338e9a1e05aa6a262816c69cdbcdf68eaf06f0b13",
}
FILES = {
    "pilot": "guest guest.mjs",
    "rehearsal": "fleet.mjs worker.mjs",
    "rehearsal/m3": "browser.mjs check-job.mjs fleet.mjs independence.mjs journey.mjs journey-fleet.mjs recovery.mjs restore.mjs services.mjs",
    "preflight": "build-simulator.mjs simulator.mjs pool-earned-server.mjs pool-earned-software.mjs pool-earned-work.mjs pool-gated.mjs page.mjs profiles.mjs",
}
MANAGEMENT = {
    "src": "account-data.ts delivery.ts fleet.ts mail.ts main.ts notices.ts passkey.ts protocol.ts recovery-checks.ts recovery.ts relay.ts renewal.ts schema.sql security.ts server.ts signup.ts store.ts subscription.ts terms.ts",
    "web": "account-data.tsx api.ts app.tsx chart.tsx dashboard.tsx gate-progress.tsx index.html progress.ts security.css security.tsx style.css subscription.tsx",
    "test": "helpers.ts renewal-helper.ts account-data.test.ts fleet.test.ts lifecycle.test.ts mail.test.ts progress.test.ts recovery.test.ts renewal.test.ts security.test.ts signup.test.ts terms.test.ts",
    "": "vite.config.ts",
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def selected(root, groups):
    for folder, names in groups.items():
        for name in names.split():
            path = root / folder / name
            if path.resolve() != path or not path.is_file():
                raise ValueError(f"Expected regular source file {name}")
            yield path.relative_to(root).as_posix(), path.read_bytes()


def public_inputs(directory, admission=False):
    for name, expected in PUBLIC.items():
        if admission and name == "page.json":
            expected = "8054167232ea797493107edce0bed4b138e09e5632b98c7156a0c54ef305ccb9"
        data = (directory / name).read_bytes()
        if name == "page.json":
            page = json.loads(data)
            page["authorityTrust"]["trustedKeys"] = []
            data = json.dumps(page, sort_keys=True, separators=(",", ":")).encode()
        if digest(data) != expected:
            raise ValueError(f"Wrong public fixture {name}")
        yield "infra/.codex/preflight/" + name, data


def bundle(files):
    data = io.BytesIO()
    with tarfile.open(mode="w", fileobj=data, format=tarfile.USTAR_FORMAT) as tar:
        for name, content in sorted(files.items()):
            item = tarfile.TarInfo(name)
            item.size = len(content)
            tar.addfile(item, io.BytesIO(content))
    return gzip.compress(data.getvalue(), mtime=0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("preflight", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--admission", action="store_true")
    parser.add_argument("--candidate", type=Path)
    args = parser.parse_args()
    files = dict(public_inputs(args.preflight, args.admission))
    source = FILES.copy()
    management = MANAGEMENT.copy()
    if args.admission:
        if not args.candidate:
            parser.error("admission requires trial management")
        source["acceptance"] = "Dockerfile boot seal operator.mjs check.mjs inspect.mjs front.mjs gate.mjs ledger.mjs routes.mjs runtime.mjs"
        source["preflight"] += " m4.mjs"
    files.update(("infra/scripts/" + n, b) for n, b in selected(ROOT / "scripts", source))
    if args.candidate:
        if digest((args.candidate / "bun.lock").read_bytes()) != "5cb15ac23644dad9a605885cdc126408bd23eed91541f632cf374f6663340e1d":
            raise ValueError("Management dependencies differ from the pinned Linux build")
        if (args.candidate / "src/trial.ts").is_file():
            management["src"] += " trial.ts trial-policy.ts"
            management["test"] += " trial.test.ts"
        elif args.admission:
            parser.error("missing trial implementation")
        files.update(("candidate/" + n, b) for n, b in selected(args.candidate.resolve(), management))
    data = bundle(files)
    with args.output.open("xb") as file:
        file.write(data)
    print(digest(data))


if __name__ == "__main__":
    main()
