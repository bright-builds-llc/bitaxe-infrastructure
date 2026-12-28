# Gate and fleet software regression

Use disposable identities and loopback services only. These commands run with disposable credentials and local mail. They never open ingress, read an operator session, use a serial device or contact an external pool. Keep the existing AWS hosts parked for this rehearsal.

## Prerequisites

Use Node 24, Chrome, Bun, Docker, Rust, jq, OpenSSL 3 and the PostgreSQL client tools. Prepare the sibling Gate and management checkouts with their locked dependencies. The current profile expects the two signed capabilities, public lease verification key and image archive from the [operator preflight](../../preflight/README.md). Only the simulated serial fixture gets a temporary signer. The installed image stays unchanged.

Run from the infrastructure checkout. Use the Gate and management revisions pinned in `scripts/staging/build-gate` and `scripts/staging/prepare`. Run from clean sibling checkouts. Build once before running the tests.

```bash
(cd ../bitaxe-turnstile-system && bun install --frozen-lockfile && cargo build --locked --bins && bun run build:browser)
(cd ../bitaxe-worker-management && bun install --frozen-lockfile)
scripts/rehearsal/m3/run
scripts/rehearsal/m3/run --simulate-delivery
scripts/rehearsal/m3/run --recovery
```

The runner creates a random loopback PostgreSQL container with temporary storage, a temporary test certificate, isolated issuer and adapter credentials, two disposable enrolled owners and a fresh synthetic session. It uses the actual management service with no mail provider. SQLite stays in memory except for the recovery run, which opens a private temporary database so it can reopen the same state after a restart. Use the management browser test separately for email verification, the passkey ceremony, access transitions and revocation.

## Failure recovery

The recovery command uses the same two simulated threshold events as the delivery test. It advances only management’s test clock. The first worker starts after the trial and grace period have elapsed. Management discards authenticated samples while access is paused. After the first renewal, the two existing identities resume reporting. During the second worker’s lease the harness drops that worker’s WSS connection, checks stale and offline transitions while the peer continues sending, then reconnects without pairing again.

A loopback proxy restarts the management service before processing the first callback and returns HTTP 503. For the second term it lets the transaction commit, restarts the service with notifications queued and drops the response. The test checks that retries carry the same body and key, both receipts survive, the incident and recovery each appear once, and the other owner sees no devices or receipts. The browser also loses the second redemption response. The harness never changes the system clock or uses a real user’s passkey.

## Evidence boundaries

- The default run submits to the reject-all fixture. Each worker must obtain a lease extension, cancel, return to baseline and leave service dates unchanged. Two additional runs close the simulated serial port and withhold renewal while the simulated device clock continues. Check both reporters at the ten-second cadence.
- Both delivery modes send one qualifying software share per worker to the [isolated verifier](../../preflight/pool-earned.md). The adapter independently verifies the share. The page and fleet progress channel must report 429 expected hashes and no extension. Only then does an ignored Rust test in the disposable cluster enqueue a marked, synthetic threshold event. The result tests proof redemption, recovery and account application only. It cannot establish a full earned term.
- The first simulated completion must add 30 days. The second drops the successful response at the local HTTPS proxy and must recover a second receipt without a third extension. Each original pass must be refused on replay. The browser checks the exact original reference before displaying success.
- Never compare the software target with physical elapsed time. Real board cooling, task headroom, device stop behavior and full-threshold work remain separate supervised checks. Keep the independent CPU rehearsal and its signup fixture disabled whenever a hardware preview is active.

The harness prints redacted counts and disposable UTC timestamps in milliseconds. Keep raw logs, session data, test secrets and device identifiers out of source control.

## M4 outage and coordinated restore

Both optional modes use isolated synthetic completion and disposable service credentials. They extend the private software rehearsal only. They never select the physical preview, change the ordinary AWS pool or earn real service.

```bash
scripts/rehearsal/m3/run --restore
HYDRAPOOL_BINARY="$PWD/../hydrapool-p1-port/target/debug/hydrapool" scripts/rehearsal/m3/run --independence
```

The restore mode uses the same recovery faults as `--recovery`. It captures an initial comparison set before browser work. After writers stop it seals a complete final set and retains expected digests separately in the test process. A fresh SQLite file and three fresh databases in the disposable cluster receive only verified files. The harness rejects a stale, absent or modified image for every role, matches Authority and adapter event identities and reconciles the two pass consumptions against the management ledger. Retrying each original callback must leave receipts, expiry, notifications and retained telemetry unchanged. Use the PostgreSQL container’s own clients. Newer host clients can introduce commands unsupported on the older server.

The checkpoint key and digests are ephemeral. This drill proves consistency at the quiescent cutoff only. It provides neither continuous archiving nor production key custody. Use the Gate and Management component tests for recovery after source removal, unresolved delivery, revocation and mail reconciliation.

The independence mode requires the matching Hydrapool fork’s P1 coordinator support, a locked local build and the tools in its `scripts/p1/README.md`. The child owns a fresh pruned Bitcoin Core regtest instance, a separate ordinary pool and two direct clients. The coordinator waits for validated jobs, stops only the disposable Authority and adapter, verifies their four listeners have closed, and requires a confirmed block. After restart the same clients confirm a second block without reconnecting. The ordinary clients never receive Gate or fleet credentials. Browser renewals then prove the restarted roles are usable.
