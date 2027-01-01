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

The private launcher arms a transient 30-second systemd timer after the first successful startup. To attach protection to an existing approved window, run `node scripts/pool-stats/sync.mjs protect STOP_EPOCH`. Use the **original approved UTC stop time** in seconds, independently checked against the fixed calendar timer. The command requires an active, network-enabled baseline. It never starts Core, powers on a host or extends a deadline.

The timer records the current systemd invocation locally. While it stays the same, zero peers or an intentional networking pause do not trigger recovery. When package maintenance restarts the service, the new invocation loads the offline configuration. Before enabling outbound networking the timer checks the unexpired deadline, node service, release hashes, private listener ownership, disabled pool, pruned main chain and absent transaction index. A cold RPC interface can take several checks. Failed checks leave the previous marker intact for retry. Monitoring stays read-only and separate from recovery.

The check leaves a stopped service stopped. For an intentional network pause that must survive a restart, disarm the recovery timer first. The timer and its private state live only until host shutdown. A reboot requires a separate inventory and window check. Leave operating-system updates enabled. The fixed deadline and the independent observer must remain in place when servicing the node.

Verify `bitaxe-private-sync-resume.timer` is active. After a maintenance restart, verify an automatic recovery entry in the resume service journal, a matching invocation marker, outbound peers, zero inbound peers, increasing height and the original shutdown time. Investigate repeated failures or unexpected configuration changes before taking any manual action.

## Local verification

Run `node --test scripts/pool-stats/{parked,sync,sync-cli}.test.mjs` and `scripts/pool-stats/sync/resume-test`. The CLI tests supply a separate PATH and synthetic AWS inventory. They never load operator credentials or use the real AWS executable.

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

## Temporary acceleration within one approved window

Use `node scripts/pool-stats/sync-resize.mjs accelerate STOP_EPOCH` only for an authorized temporary upgrade. The argument is the existing absolute UTC stop in epoch seconds. Start with a running m7i.large that has connected outbound peers, an active initial download and more than 15 minutes left. Check current charges, local availability, EC2 permissions, service health and room in the operator budget first. Capture the current five-minute series as a baseline. Do not run this alongside another power operation.

The command writes a private owner-only journal under the infrastructure checkout's ignored `.codex/tasks/`. Retain it for the return. It binds the resize to the instance, encrypted root volume and stop time. Core shuts down before EC2 stops. The workflow modifies the type of that same instance, leaves gp3 unchanged and rechecks the booted host and its private network policy. It requires the existing chainstate and block index and uses a one-boot `-dbcache=8192` override on the 32 GiB r7i.xlarge. The checked-in configuration stays offline at startup. Only a verified launch enables outbound networking. Recovery, monitoring and the calendar cutoff must all be armed again.

This direct change intentionally differs from CloudFormation's baseline instance type. Avoid redeploying the stack during the window. If accelerated startup fails, the command attempts to return the same stopped host and disk to the baseline. Inspect actual AWS state after any interrupted command. Never create a new window or terminate an instance as a retry.

### Stop early and return while parked

Arm a stop-on-completion check with `node scripts/pool-stats/sync.mjs park STOP_EPOCH` only for a window specifically authorized to stop early. It checks the accelerated node every five minutes. Two consecutive readings 4–7 minutes apart must report the same process, a current mainnet tip, matching blocks and headers, verification progress at least 99.9%, initial download finished, outbound peers, no inbound peers and no Core warnings. The second reading must confirm the earlier block is still on the active chain. The helper saves final aggregate metrics, stops Core, checks inactivity and requests guest poweroff. The original absolute UTC timer remains the fallback. Neither operation terminates the instance.

The [temporary AWS return rule](../return/README.md) changes only the stopped host's type after a guest shutdown. The normal return never boots the instance. Inspect the encrypted disk and type after shutdown. If the AWS rule missed the event, first verify the actual state and identity. After expiry, `node scripts/pool-stats/sync-resize.mjs restore-parked STOP_EPOCH` is a stopped-only fallback for the recorded machine and disk. Starting another window requires separate authorization.

## Performance measurements

Each boot starts its own five-minute series so restart gaps do not count as slow validation. The probe records aggregate CPU counters, I/O wait, available memory, process RSS, Core read and write byte counters, and its cache profile. `estimate` derives CPU busy and wait percentages across vCPUs, verification percentage points per hour, block rate, disk and network MiB/s from counter deltas. The optional interval uses a reading near 20 minutes ago when possible. It is absent until enough data exists or when counters reset. Linux RSS can include file-backed memory. Compare equivalent windows with EBS and EC2 metrics, and account for different blocks and cache warmth before inferring the cause of a change.

## Estimating completion

Use `node scripts/pool-stats/sync.mjs estimate` with the monitor installed. It reads fresh status and up to 14 aggregate samples from this window. It estimates completion from the change in verification progress over the closest available intervals to 20 minutes and one hour. Projected UTC times assume a constant rate. The remaining margin can be negative. Early blocks, changing workloads and storage stalls can substantially change the estimate.

The estimate warns about missing samples and withholds a forecast if the node is stalled, the history is stale or regressing, peers are absent, available space is low, or initial download has ended. A transient read failure triggers one bounded retry per read-only RPC. The monitor can upgrade the original pinned probe without restarting Core or resetting its deadline. It refuses unknown local edits. Monitor gaps do not count as evidence of a Core restart.
