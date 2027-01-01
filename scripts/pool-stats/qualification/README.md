# Qualifying an ordinary source

These checks address different questions. Keep the site synthetic until the real, dedicated deployment and its source have passed the full plan. None of these commands opens a port on the AWS host, changes pool policy, signs work or enables publication.

## 1. Check the private Bitcoin node

From the infrastructure root run `node scripts/pool-stats/qualification/readiness.mjs`. It checks the existing Ohio staging host through Systems Manager. The active sync must have its node-only probe and stop timer. Exit 1 means the inspection could not be completed. Exit 2 means one or more prerequisites are unmet. The command prints only a verdict and coarse reasons.

An independent comparison requires a fresh, separately trusted view of the mainnet tip. Pass a local JSON file as the only argument. Its fields are `chain` (main), `blocks` (height), `bestblockhash` (64 lowercase hex characters) and `observedAt` (UTC epoch seconds). Never derive that file from the node being checked. A missing, mismatching or over-two-minute-old reference leaves the check incomplete. Recheck both ends when a block arrives between measurements.

The proposed private profile requires a recent matching tip, completed initial download, pruning, outbound peers, no inbound peers, at least 16 GiB free, one local hash-block notification at port 28332 and no legacy staging sockets. The sync-only host intentionally has no pool ZMQ feed. Do not reconfigure the running node, disable shared listeners or open ingress to make the preflight pass. Plan a dedicated environment and approved handoff first.

## 2. Prepare a disabled deployment draft

Run `python3 -B prepare_deployment.py "$PLAN_JSON" "$NEW_DIRECTORY"` here on the operator's machine. This writes files locally. It never calls AWS, contacts a node, starts a service, generates credentials or approves a release.

Use absolute paths outside Git. Prepare a private JSON file with mode 0600 and pick a new output directory under an existing owner-only directory with mode 0700. The plan accepts exactly these fields.

| Field                              | Purpose                                                                                                                                                                                 |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `policy`                           | Use `degen-pool-v1` for the approved 210 basis point split including transaction fees.                                                                                                  |
| `root`                             | Intended absolute Linux state directory. Use only letters, digits, underscores, hyphens and single slashes. The draft reserves distinct children named `store`, `metrics` and `export`. |
| `fee_address`, `bootstrap_address` | Proposed distinct receiving destinations. Never include key material. The renderer checks syntax only.                                                                                  |
| `stratumPort`, `apiPort`           | Explicit distinct loopback ports outside the staging and Core ports.                                                                                                                    |
| `minimum`, `initial`, `maximum`    | Explicit positive integer difficulty bounds in ascending order. No fixture settings are assumed for deployment.                                                                         |

Review both `pool.toml.disabled` and `bitcoin.conf.disabled`. The draft keeps Core networking and wallet support off, adds one local block notification endpoint and disables share-chain peer discovery. The renderer leaves the sync-only configuration unchanged. A successful run writes `candidate.json` last with both file hashes, `reviewed: false` and `activation: false`. Treat any incomplete directory as unusable. Rebuild under a fresh name. The hashes describe the draft and cannot substitute for independent approval.

Before any handoff, check the draft TOML against a separate wallet record using section 4. Bind the review to the exact bytes. An independently authorized installation must preserve those bytes, use a fresh state directory, verify both release binaries and repeat section 3 on the host. For the next step see the [private installation and rollback rehearsal](WINDOW.md). Remote transfer, host activation and mining admission remain separate.

## 3. Check the profile and closed runtime

Use Python 3.11 or later on Linux. Run under the service identity with permission to read its own private files, inspect both processes via procfs and see their TCP socket owners with `ss`. Use a dedicated process and network namespace or equivalently isolated host. An uninspectable listener fails the check.

The reviewed policy is an operator-owned JSON file, outside the pool state root. Supply these fields from trusted release and reward-policy reviews.

| Field                           | Value                                                                      |
| ------------------------------- | -------------------------------------------------------------------------- |
| `network`                       | `mainnet`                                                                  |
| `config`, `export`              | Absolute paths to the private TOML and ordinary export directory           |
| `configSha256`                  | SHA-256 of the reviewed TOML, including the exact approved payout settings |
| `minimum`, `initial`, `maximum` | Explicit integer difficulty bounds                                         |
| `pool`, `core`                  | Each has an absolute executable `path` and its reviewed `sha256`           |

Keep inputs private. The check trusts the review file. A digest is not approval, and this tool does not validate address ownership. Do not accept a self-generated manifest from a running candidate as independent evidence. Credentials must stay out of the configuration and reports.

1. Before first launch run `python3 -B inspect_source.py /absolute/path/to/review.json` from this directory. The 0700 state root must contain only the private TOML. Store, metrics and exports must be three distinct new direct children. A nonempty metrics directory can restore unrelated totals. Do not discard old state to pass the check. Use a new private root for qualification.
1. Once a dedicated instance has been separately authorized and started, keep mining admission closed. Run `python3 -B inspect_source.py /absolute/path/to/review.json POOL_PID CORE_PID`. Supply the two numeric process IDs locally. The tool checks binary identity, launch arguments, runtime overrides, private state and exact TCP listeners. It requires a second fresh export from the same instance at the expected cadence. The pre-admission baseline must be empty.
1. The closed mainnet profile permits four loopback TCP listeners owned by the selected processes. They are ordinary Stratum, the pool API, Core RPC and Core block notification. Do not reuse the staging ports. In staging, ordinary TLS and the Gate adapter can both feed the same backend. A label in a metrics file cannot prove traffic separation. The closed profile requires an empty peer listen address and no dial peers. Hydrapool's `wait_for_chain_sync` refers to the P2Pool share chain. It is false for the isolated solo profile. Verify Bitcoin Core sync independently in step 1.

These are point-in-time checks before admission. They do not guarantee future routing or qualify a restored store. Repeat on the intended host. Require separately reviewed ingress, continuing isolation, independent payout verification and the [full-day comparison](../README.md#compare-a-private-day-before-public-cutover) before a public launch.

## 4. Check the v1 payout offline

The operator approved the 97.9% miner and 2.1% service split on 1 January 2027, including transaction fees. Destination approval is separate. Use this check alongside the source inspection above. It never starts the pool or contacts the AWS node.

Use a trusted local Docker daemon at `/var/run/docker.sock` with the Linux amd64 `ubuntu:noble` image already present. The helper uses the x86-64 Linux Bitcoin Core 31.1 tarball pinned in `scripts/staging/prepare`. It checks the archive digest inside a temporary container with networking disabled, runs Core at genesis without a wallet and sends addresses and transaction bytes over standard input. No wallet files or operator configuration are mounted.

Keep all review inputs outside Git in an owner-only directory. Use absolute paths to regular files with mode 0600. Never supply keys or recovery words.

1. Review the exact TOML and record its `config` path, `configSha256` and `network` in the review JSON described in section 3. Only these three fields are used here. The full source check also requires the other fields.
1. Independently verify each receive address on the controlling wallet. Prepare a separate JSON object containing exactly `policy` (the string `degen-pool-v1`), `fee_address` and `bootstrap_address` from the wallet review. Copying these values from the TOML defeats the comparison. The TOML's `solo_address` must equal `bootstrap_address`.
1. Run the destination check from this directory. Require the `destinations` verdict and record the decision privately. Core checks validity and distinct output scripts. It cannot establish ownership.

```bash
python3 -B review_payout.py "$CORE_ARCHIVE" "$REVIEW_JSON" "$DESTINATIONS_JSON"
```

During a separately authorized closed rehearsal, capture the complete serialized coinbase from the miner's job as one line of hex. Create a copy of the independent destination record with two additional fields. Set `miner_address` to the controlled worker's own distinct address and `rewardSats` to the integer `coinbasevalue` from the independently matched Core template. Deriving the expected total from the transaction under test would hide underpayment.

```bash
python3 -B review_payout.py "$CORE_ARCHIVE" "$REVIEW_JSON" "$JOB_EXPECTATIONS_JSON" "$COINBASE_HEX_FILE"
```

Require the `coinbase-payouts` verdict. The first two outputs must pay the worker and service, in that order. The service receives the floor of total satoshis times 210 divided by 10,000. The worker receives the remainder. Only two or three additional zero-value OP_RETURN outputs are allowed. This checks payout accounting for the supplied transaction. Template identity, commitment contents, block validity, runtime identity and authorization require separate checks. A failure stops the review. Neither verdict authorizes hashing or deployment.

## 5. Reproduce without AWS

Use `python3 -B -m unittest test_policy test_payout test_deployment test_window` and `node --test readiness.test.mjs` in this directory. The tests include synthetic configuration values only. Set `PAYOUT_TEST_CORE` to the pinned archive path to include the local Docker integration tests. CI runs the unit tests without the archive.

Run `./rehearse` from a non-root operator account with the pinned sibling revisions, Docker, curl, shasum and Git. The builder uses a temporary 7 GiB memory filesystem inside a container limited to 14 GiB. It fetches dependencies and compiles the locked Hydrapool revision. The separate non-root test runtime has no external network, a read-only root filesystem and disposable state. The operator's AWS credentials and live wallets are never mounted.

The first run uses the pinned Gate repository's test **template only** with its explicit loopback peer socket. No Gate server is launched. The second disables that socket to match the four-listener private layout. Both run the real Core 31.1 and Hydrapool variable-difficulty harness, reject low shares, check two fresh exports, introduce an unexpected client and extra loopback listeners, then recheck after the controls are removed. Private build logs and binaries stay under the ignored infrastructure task directory. The result covers regtest and does not authorize any mainnet action.
