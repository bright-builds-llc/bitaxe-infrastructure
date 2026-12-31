# Private Bitcoin Core sync window

**Scope.** Only use this path after the operator authorizes a paid mainnet node sync. It targets the existing Ohio staging host. It has no web deployment, Route 53 write, wallet setup, miner admission or pool startup step. The operator's normal staging power command publishes a DNS record, so do not mix these workflows.

## Preflight

Run `node scripts/pool-stats/sync.mjs plan` from the infrastructure checkout. The default action is the same read-only check. A successful plan means the parked host matches the expected inventory and budget alerts, including a guest shutdown action of **stop**. The root EBS volume survives stopping the instance. Termination deletes the volume. Budget alerts are not an enforced spending limit.

Before starting, verify the remaining budget and agree on the operating window. The normal pilot services may restart when the host boots. Check that no other operator is using this host. Keep both mainnet templates disabled. No update to the shared `scripts/staging/health` is needed. That check expects a parked mainnet profile and will not pass during an active sync.

## Operator actions

- After authorization only, `node scripts/pool-stats/sync.mjs start HOURS` takes an explicit whole number from 1 through 72. The range bounds this operator tool, not the time required for a full sync. It checks the host before and after boot and addresses Systems Manager by the verified instance ID. An unexpected prior power state aborts without an automatic shutdown. If a verified boot fails a later check, the runner requests a stop on that same instance.
- The host verifies the pinned 31.1 Linux binaries, checks for conflicting services and reserves room for the 50,000 MiB pruning target plus 16 GiB working space. It reuses only the dedicated account's private data directory. The transient service starts with networking disabled. Only after verifying chain, pruning, network state and absence of the transaction index does the guest enable outbound peer connections. RPC stays on loopback with local cookie authentication.
- `node scripts/pool-stats/sync.mjs status` reads the chain, block and header counts, initial download status, verification progress, tip time, outbound connection count and free space. Check progress, available storage and spend throughout the window. A current tip, matching blocks and headers, peers and completed initial download need live verification. The command does not assert that a pool is ready.
- `node scripts/pool-stats/sync.mjs stop` stops the recognized node service and parks the host. The guest schedules a one-time poweroff at a fixed UTC instant and verifies that instant before starting Core. A relative timer shifted during unattended maintenance in the first window. The deadline starts during guest setup and does not include instance boot time. Its timer is transient. An interrupted launch, manual reboot or management failure requires checking the actual EC2 state and stopping the authorized host if it is still running. Re-run the read-only plan once parked.

## Recovery after package maintenance

A service restart reloads the offline configuration. If downloads stop, check Core's actual network state, the service start time, package logs and the original approved deadline before restarting anything. Check that the correct binaries, private RPC binding, pruned main chain, disabled pool and closed firewall remain intact. A restart of Core alone does not restore networking. Within the original authorized window, after ruling out an intentional pause and verifying the shutdown timer, the local cookie-authenticated RPC `setnetworkactive true` resumes peer connections in place. Verify outbound peers, zero inbound peers and increasing block height. Do not reset the elapsed window or disable system updates.

## Local verification

Run `node --test scripts/pool-stats/{parked,sync,sync-cli}.test.mjs`. The CLI tests supply a separate PATH and synthetic AWS inventory. They never load operator credentials or use the real AWS executable.

For the binary smoke test, set `CORE_BIN` to the absolute directory containing the extracted x86-64 Linux `bitcoin-cli` and `bitcoind` from the archive pinned in `scripts/staging/prepare`. Verify that digest before running. From the repository root use a local Ubuntu Noble image with the network disabled.

```bash
docker run --platform linux/amd64 --pull never --rm --network none --read-only \
    --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:rw,noexec,nosuid \
    --user 65534:65534 -v "$CORE_BIN:/opt/bin:ro" \
    -v "$PWD/scripts/pool-stats/sync:/opt/test:ro" ubuntu:noble bash /opt/test/offline
```

The container checks the offline configuration at genesis with zero peers. It does not exercise Systems Manager, systemd timers, live peer traffic or initial block download.

## Progress during an approved window

`node scripts/pool-stats/sync.mjs status` also reports preliminary headers, bytes transferred, bytes stored, the guest observation time and the planned stop time. The two timestamps are UTC epoch seconds. A zero block count can occur while the node is still checking headers. A block count alone is not a time estimate. Even `at-reported-tip` needs an independent tip check before qualification.

For local history on the host, run `node scripts/pool-stats/sync.mjs monitor` during the window. It verifies the running inventory, existing Core service and stop timer. It installs a transient five-minute sampler plus an immediate reading. The sampler writes aggregate JSON lines under the root-only `/opt/bitaxe/runtime/sync-START.jsonl` on the existing encrypted volume. It never sends peer identities or RPC credentials to the operator. It has no authority to extend the deadline, start mining or publish a feed. The timer ends at shutdown. The file remains for review on the next authorized boot.

The status command and monitor require a working Systems Manager connection. A failed probe means the readings need investigation. It is not permission to start another window.

## Estimating completion

Use `node scripts/pool-stats/sync.mjs estimate` with the monitor installed. It reads fresh status and up to 14 aggregate samples from this window. It estimates completion from the change in verification progress over the closest available intervals to 20 minutes and one hour. Projected UTC times assume a constant rate. The remaining margin can be negative. Early blocks, changing workloads and storage stalls can substantially change the estimate.

The estimate warns about missing samples and withholds a forecast if the node is stalled, the history is stale or regressing, peers are absent, available space is low, or initial download has ended. A transient read failure triggers one bounded retry per read-only RPC. The monitor can upgrade the original pinned probe without restarting Core or resetting its deadline. It refuses unknown local edits. Monitor gaps do not count as evidence of a Core restart.
