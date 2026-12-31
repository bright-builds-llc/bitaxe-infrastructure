# Qualifying an ordinary source

These checks address different questions. Keep the site synthetic until the real, dedicated deployment and its source have passed the full plan. None of these commands opens a port on the AWS host, changes pool policy, signs work or enables publication.

## 1. Check the private Bitcoin node

From the infrastructure root run `node scripts/pool-stats/qualification/readiness.mjs`. It checks the existing Ohio staging host through Systems Manager. The active sync must have its node-only probe and stop timer. Exit 1 means the inspection could not be completed. Exit 2 means one or more prerequisites are unmet. The command prints only a verdict and coarse reasons.

An independent comparison requires a fresh, separately trusted view of the mainnet tip. Pass a local JSON file as the only argument. Its fields are `chain` (main), `blocks` (height), `bestblockhash` (64 lowercase hex characters) and `observedAt` (UTC epoch seconds). Never derive that file from the node being checked. A missing, mismatching or over-two-minute-old reference leaves the check incomplete. Recheck both ends when a block arrives between measurements.

The proposed private profile requires a recent matching tip, completed initial download, pruning, outbound peers, no inbound peers, at least 16 GiB free, one local hash-block notification at port 28332 and no legacy staging sockets. The sync-only host intentionally has no pool ZMQ feed. Do not reconfigure the running node, disable shared listeners or open ingress to make the preflight pass. Plan a dedicated environment and approved handoff first.

## 2. Check the profile and closed runtime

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

## 3. Reproduce without AWS

Use `python3 -B -m unittest test_policy` and `node --test readiness.test.mjs` in this directory. The tests include synthetic configuration values only.

Run `./rehearse` from a non-root operator account with the pinned sibling revisions, Docker, curl, shasum and Git. The builder uses a temporary 7 GiB memory filesystem inside a container limited to 14 GiB. It fetches dependencies and compiles the locked Hydrapool revision. The separate non-root test runtime has no external network, a read-only root filesystem and disposable state. The operator's AWS credentials and live wallets are never mounted.

The first run uses the pinned Gate repository's test **template only** with its explicit loopback peer socket. No Gate server is launched. The second disables that socket to match the four-listener private layout. Both run the real Core 31.1 and Hydrapool variable-difficulty harness, reject low shares, check two fresh exports, introduce an unexpected client and extra loopback listeners, then recheck after the controls are removed. Private build logs and binaries stay under the ignored infrastructure task directory. The result covers regtest and does not authorize any mainnet action.
