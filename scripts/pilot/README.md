# M4 closed Linux rehearsal

Run the [browser and recovery scenarios](../rehearsal/m3/README.md) against disposable copies on the private Ohio **regtest** host. This exercises the deployed Linux Gate and Hydrapool binaries and a reviewed management source bundle. The paired pilot remains on its existing release. No browser chooser, live account, device, external mailbox or signup invitation is needed.

## Prepare the window

- Use an authorized private window with the staging budget and shutdown timer checked. Start only the regtest instance without publishing DNS. Require zero inbound rules, no preview, local mail, disabled enforcement and disabled renewal starts on the paired pilot. Verify the [runtime manifest](../release/README.md) separately. The runner requires a healthy, already running host and leaves power management to the operator.
- Use an x86-64 Linux host with Docker and the three matching local release images. The [build script](prepare) checks out exact public Git revisions in fresh directories. It copies packaged files from **new unstarted containers** by image digest. Docker fetches build tools, pinned dependencies, Chromium and a hash-checked Core 31.1 archive before any fixture secrets exist. This test image is disposable. It is unsuitable for distribution.
- On the operator machine, prepare the [public simulator inputs](../preflight/README.md) for the original `relay-a3dcac6c` software profile. Supply the directory containing `page.json` and `trust/`. The packer strips the live authority list and compares all four public inputs with fixed hashes. It deliberately excludes the private registry, key material, environments, browser profiles, actual telemetry and build output.
- Review the infrastructure checkout and the management source before transmission. SSM retains command text including the encoded source. Use only source suitable for publication. Verify the file list and contents of the archive in private scratch space. Keep the dependency lock identical to the release. Run from the infrastructure root with Bash, Python 3, AWS CLI, jq, shasum and OpenSSL installed.

```bash
umask 077
scratch=$(mktemp -d)
inputs=.codex/preflight
management=../bitaxe-worker-management
digest=$(python3 -B scripts/pilot/pack.py "$inputs" "$scratch/input.tgz" --candidate "$management")
tar tzf "$scratch/input.tgz"
mkdir "$scratch/review"
tar xzf "$scratch/input.tgz" -C "$scratch/review"
```

After inspection, run the following with the same shell settings. The operator command repacks the files and refuses a different digest before contacting AWS.

```bash
scripts/pilot/hosted "$inputs" "$management" "$digest"
```

## What a pass means

Every mode starts a nonroot container with zero capabilities, a read-only root and inputs, disposable memory-backed storage, no Docker socket, no published ports and only loopback networking. PostgreSQL 16, SQLite, TLS, credentials, a local mailbox and the browser profile are fresh. The isolated pool uses the fork's original verifier with its pinned download supplied from the verified cache. No ordinary work is a subscription payment.

| Mode             | Required observation                                                                                                                                                                                                                                                                               |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--components`   | Management tests pass on Linux, including uncertain mail, closed accounts, retired passkeys and recovery after source removal.                                                                                                                                                                     |
| `--journey`      | Email follows signup proof. Two simulated workers pair to one owner. A peer cannot claim or export their history. One lost reply still yields one 30-day extension.                                                                                                                                |
| `--restore`      | A lapsed account resumes after renewal. Only one reporter goes offline. Two ordinary connections survive the predecessor receipt transaction. Five callback attempts result in two receipts. All four disposable originals are removed before restore. Reject stale, incomplete and modified sets. |
| `--independence` | The same two ordinary clients confirm blocks during an Authority and adapter stop and after restart. The service gets 210 basis points including transaction fees.                                                                                                                                 |
| `--zero`         | A separate no-fee control confirms one block with zero service satoshis.                                                                                                                                                                                                                           |
| `--interruption` | Interrupt a single simulated worker with acknowledged CPU work pending. Require local restoration and zero extension. Synthetic completion is disabled.                                                                                                                                            |

Completed Gate actions each use a CPU share worth 429 expected hashes plus an explicit synthetic threshold event. These actions cannot establish physical earnings. The simulated relay outage advances only a service test clock. The recovery key and evidence live for one test process. Recovery covers a complete quiesced cutoff, with no protection demonstrated for later events, loss of the whole process or operator key loss. The predecessor runs only its receipt transaction. Never expose a pre-migration login server to the migrated database.

## Close the window

The runner attempts cleanup on exit. If the connection fails, use the recorded window directory under `/var/tmp` and inspect the disposable container and build status before retrying [cleanup](cleanup) through the regtest host helper. Never remove a live image or globally prune Docker. Public toolchain layers can remain cached. Check health and the runtime manifest again. Park the instance and verify no inbound rules or published addresses. Remove the local review copy when finished. Keep only redacted counts, revisions, content digests and timings in shared evidence.

For offline verification run `python3 -B -m unittest discover -s scripts/pilot` and `shellcheck scripts/pilot/{prepare,hosted,send,guest,launch,cleanup}`. CI has no cloud or hardware access.
