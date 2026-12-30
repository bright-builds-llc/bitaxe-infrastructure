# bitaxe-infrastructure

<!-- bright-builds-rules-readme-badges:begin -->

<!-- Managed upstream by bright-builds-rules. If this badge block needs a fix, open an upstream PR or issue instead of editing the downstream managed block. Keep repo-local README content outside this managed badge block. -->

[![GitHub Stars](https://img.shields.io/github/stars/bright-builds-llc/bitaxe-infrastructure)](https://github.com/bright-builds-llc/bitaxe-infrastructure)
[![License](https://img.shields.io/github/license/bright-builds-llc/bitaxe-infrastructure?style=flat-square)](./LICENSE)
[![Bright Builds: Rules](https://raw.githubusercontent.com/bright-builds-llc/bright-builds-rules/main/public/badges/bright-builds-rules-flat.svg)](https://github.com/bright-builds-llc/bright-builds-rules)

<!-- bright-builds-rules-readme-badges:end -->

Private operators can use this repository to reproduce the [Bitaxe projects](https://github.com/bright-builds-llc/bitaxe-projects) pilot in AWS Ohio. Each chain has a separate VPC, security group, encrypted disk, host, WebAuthn origin, role and data directory. The default security group has no inbound rules. Use Systems Manager for administration. No SSH key or static AWS credential belongs on a host.

**Safety boundary.** This runbook starts regtest only. Mainnet preparation writes disabled templates with missing payout destinations. It cannot issue live work. Real boards need separate owner-signed trust and approval. Keep regtest keys, fixtures and work settings out of live deployments.

## Provisioning

Use AWS CLI v2, Bash, jq, OpenSSL, Node 24 and a private staging account profile. Run commands from this checkout. Keep a separate profile for the parent DNS account. Delegate only the public child zone `bitaxe.brightbuildsllc.us` to the four NS values from the staging Route 53 zone. Confirm authoritative delegation before requesting certificates. Never copy parent credentials into the staging account.

```bash
export AWS_DEFAULT_REGION=us-east-2
aws cloudformation validate-template --template-body file://stack.yml
for chain in regtest mainnet; do
    aws cloudformation deploy --template-file stack.yml --stack-name "bitaxe-staging-$chain" \
        --capabilities CAPABILITY_IAM --parameter-overrides "Chain=$chain" --tags Project=bitaxe-staging
done
scripts/staging/dns
scripts/staging/certificate-role
```

Wait for both Systems Manager agents and cloud-init to finish. The certificate policy limits changes to the relevant ACME TXT name. Each server terminates HTTPS and TLS Stratum in nginx, forwards only to loopback, and blocks the internal grant endpoint. The certificate renewal hook reloads nginx. The host runner checks the selected stack and the on-disk chain marker before running stdin as root. **SSM keeps command and output history.** Pass scripts and public revisions only. Never send credentials, private keys, verification codes or database dumps as command text or output.

```bash
for chain in regtest mainnet; do
    scripts/staging/host "$chain" <scripts/staging/prepare
    scripts/staging/host "$chain" <scripts/staging/ingress
    scripts/staging/host "$chain" <scripts/staging/bitcoin
done
scripts/staging/host mainnet <scripts/staging/pool
scripts/staging/host mainnet <scripts/staging/health
scripts/staging/power stop mainnet
```

## Supervised USB updates

Prefer the [application-only USB operator tool](scripts/usb-update/README.md) for the two registered development boards. It defaults to read-only preflight and uses ESP32-S3 automatic bootloader entry on an authorized update. It preserves Wi-Fi OTA button protection. Supervised USB writes and post-boot checks passed on both registered miners.

## Regtest journey

**CPU workers only.** Keep ASICs off the scaled regtest listeners. Use the [isolated transport preflight](scripts/preflight/README.md) for the two simulated board profiles and [viewer access](scripts/preflight/access.md) for a second network.

The pool uses Bitcoin Core 31.1, a test-only wallet, distinct native SegWit addresses and 210 basis points. Hydrapool checks proposals before handing out jobs. Only regtest uses scaled difficulty. HTTPS and relay traffic use 443. Ordinary Stratum uses TLS on 3333 and the Gate adapter uses TLS on 3334. Internal gRPC, Core RPC, SQL and plaintext Stratum stay local.

```bash
scripts/staging/host regtest <scripts/staging/build-pool
scripts/staging/host regtest <scripts/staging/pool
scripts/staging/operator open
scripts/rehearsal/ordinary
scripts/staging/host regtest <scripts/staging/build-gate
scripts/staging/host regtest <scripts/staging/regtest-gate
scripts/staging/host regtest <scripts/staging/isolation
scripts/staging/host regtest <scripts/staging/health
REHEARSAL_FLEET=1 scripts/rehearsal/aws-regtest
scripts/staging/host regtest <scripts/staging/recovery
scripts/staging/host regtest <scripts/staging/health
scripts/staging/power stop regtest
```

The ordinary test expects the Authority to be offline. It submits a regtest block, checks the height increase and verifies both on-chain outputs. The [browser test](scripts/rehearsal/README.md) requires the management checkout's locked Playwright dependencies and Chrome. It checks a real non-block share before using a synthetic threshold fixture. It exercises an isolated mailbox and virtual passkey. The optional two simulated miners use the same WSS endpoint as the firmware. The runner creates and removes only a fresh private rehearsal directory. An existing directory blocks it.

The management service uses the local test mailbox. External delivery requires a separately approved sender, recipient and restricted instance role. Follow the [management delivery guide](https://github.com/bright-builds-llc/bitaxe-worker-management#delivery-and-reconciliation). Never point the synthetic mailbox runner at external delivery.

## Restart and recovery

Run `scripts/staging/power start regtest` and then `scripts/staging/operator open`. The operator command scopes ingress to one IPv4 address. The startup command refreshes the dynamic A record. Verify health again before accepting work. The stop command closes those rules, withdraws the matching record, waits out its TTL and stops the instance. Use this command before the four-hour emergency poweroff timer. After an unexpected stop, check for a stale A record and remove it before reuse. Restart stopped hosts for scheduled certificate checks.

The recovery rehearsal interrupts service on isolated regtest. Run it after a successful enrollment with no other operators connected. It restarts the Gate, PostgreSQL and management, repeats a consumed test callback, requires the signup challenge to stay closed and compares durable counts.

A service restart reuses the host's encrypted storage under `/opt/bitaxe` and Core data under `/var/lib`. The management pilot has one SQLite writer. Gate roles have separate PostgreSQL databases. Never restore a snapshot that could resurrect consumed passes or revoked devices. Stop accepting work and drain sessions before changing payout terms. Rebuild pinned revisions only after checking schema compatibility. A stack deletion or replacement can destroy the root disk. Stop instead, or take and verify a private encrypted backup first.

## Monthly cost target

The Ohio on-demand pricing sample uses 730 hours per month and excludes tax, network egress, DNS queries, EBS snapshots, surplus CPU credits and email. Recheck pricing before provisioning.

| Scenario            | Assumption                                                                                  | Approximate subtotal |
| ------------------- | ------------------------------------------------------------------------------------------- | -------------------- |
| Parked              | 280 GB gp3 at $0.08 per GB-month and one $0.50 public zone                                  | $22.90               |
| Initial sync window | Parked storage plus 72 hours of m7i.large at $0.1008 and one public IPv4 at $0.005 per hour | $30.52               |
| Steady pilot        | Parked storage, full-time m7i.large, 80 hours of t3.large at $0.0832 and IPv4 while running | $107.19              |
| Both always on      | Parked storage and 730 hours for both hosts and IPv4 addresses                              | $164.52              |

The 72-hour sync window is illustrative. Actual initial sync duration, network transfer and storage headroom require measurement. The mainnet template has pruning enabled and stays offline. Review spend before exceeding $150. Limit regtest hours first.

`scripts/staging/budget preview` proposes 50%, 80% and 100% actual-spend alerts. After checking [cost allocation tag activation](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/activating-tags.html), set `BUDGET_INBOX` privately to an approved operator inbox and use `scripts/staging/budget create`. The filter covers only charges tagged `Project=bitaxe-staging`. Review untagged storage, addresses, DNS and transfer separately. Alerts do not enforce a spending cap.

## Private pool statistics

Use the [ordinary-pool delivery rehearsal](scripts/pool-stats/README.md) to test private AWS publication, read isolation and checkpoint recovery with saved or live local regtest input. It uses a temporary stack and leaves the pilot hosts parked.

## Private M4 readiness

Follow the [candidate verifier](scripts/release/README.md) for a clean source and artifact comparison. Run the [ordinary-pool outage and coordinated restore](scripts/rehearsal/m3/README.md#m4-outage-and-coordinated-restore) on disposable services. The read-only `scripts/staging/budget check` command verifies the tagged monthly limit and all three alerts. It checks the exact email destination when `BUDGET_INBOX` is provided privately.

Use the [closed Linux rehearsal](scripts/pilot/README.md) to run the M4 account journey, pending-work interruption, ordinary pool controls and four-store recovery in isolated containers. Keep the paired pilot and its data on their existing release.

The [M4 work-only rehearsal](scripts/acceptance/README.md) checks the Gamma heartbeat profile, independent TLS routes and a disposable signup-to-renewal account. Run the software checks before scheduling a supervised board session.

## Offline checks

Run `node --test scripts/rehearsal/*.test.mjs`, `shellcheck scripts/staging/* scripts/rehearsal/{ordinary,aws-regtest}` and `bun scripts/bright-builds-check.ts all`. CI does not use live AWS credentials or hardware.
