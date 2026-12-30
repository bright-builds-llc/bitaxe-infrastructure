# Private Bitcoin Core sync window

**Scope.** Only use this path after the operator authorizes a paid mainnet node sync. It targets the existing Ohio staging host. It has no web deployment, Route 53 write, wallet setup, miner admission or pool startup step. The operator's normal staging power command publishes a DNS record, so do not mix these workflows.

## Preflight

Run `node scripts/pool-stats/sync.mjs plan` from the infrastructure checkout. The default action is the same read-only check. A successful plan means the parked host matches the expected inventory and budget alerts, including a guest shutdown action of **stop**. The root EBS volume survives stopping the instance. Termination deletes the volume. Budget alerts are not an enforced spending limit.

Before starting, verify the remaining budget and agree on the operating window. The normal pilot services may restart when the host boots. Check that no other operator is using this host. Keep both mainnet templates disabled. No update to the shared `scripts/staging/health` is needed. That check expects a parked mainnet profile and will not pass during an active sync.

## Operator actions

- After authorization only, `node scripts/pool-stats/sync.mjs start HOURS` takes an explicit whole number from 1 through 72. The range bounds this operator tool, not the time required for a full sync. It checks the host before and after boot and addresses Systems Manager by the verified instance ID. An unexpected prior power state aborts without an automatic shutdown. If a verified boot fails a later check, the runner requests a stop on that same instance.
- The host verifies the pinned 31.1 Linux binaries, checks for conflicting services and reserves room for the 50,000 MiB pruning target plus 16 GiB working space. It reuses only the dedicated account's private data directory. The transient service starts with networking disabled. Only after verifying chain, pruning, network state and absence of the transaction index does the guest enable outbound peer connections. RPC stays on loopback with local cookie authentication.
- `node scripts/pool-stats/sync.mjs status` reads the chain, block and header counts, initial download status, verification progress, tip time, outbound connection count and free space. Check progress, available storage and spend throughout the window. A current tip, matching blocks and headers, peers and completed initial download need live verification. The command does not assert that a pool is ready.
- `node scripts/pool-stats/sync.mjs stop` stops the recognized node service and parks the host. The guest also schedules a one-time poweroff at the selected deadline. The deadline starts during guest setup and does not include instance boot time. Its timer is transient. An interrupted launch, manual reboot or management failure requires checking the actual EC2 state and stopping the authorized host if it is still running. Re-run the read-only plan once parked.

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
