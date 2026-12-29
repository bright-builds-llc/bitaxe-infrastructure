# Gate and fleet software regression

Use disposable identities and loopback services only. These commands run with disposable credentials and local mail. They never open ingress, read an operator session, use a serial device or contact an external pool. Keep the existing AWS hosts parked for this rehearsal.

## Prerequisites

Use Node 24, Chrome, Bun, Docker, Rust, jq, OpenSSL 3 and the PostgreSQL client tools. Prepare the sibling Gate and management checkouts with their locked dependencies. The current profile expects the two signed capabilities, public lease verification key and image archive from the [operator preflight](../../preflight/README.md). Only the simulated serial fixture gets a temporary signer. The installed image stays unchanged.

Run from the infrastructure checkout. Use the Gate and management revisions pinned in `scripts/staging/build-gate` and `scripts/staging/prepare`. Run from clean sibling checkouts. Build once before running the tests.

```bash
(cd ../bitaxe-turnstile-system && bun install --frozen-lockfile && cargo build --locked --bins && bun run build:browser)
(cd ../bitaxe-worker-management && bun install --frozen-lockfile && bun run build)
scripts/rehearsal/m3/run
scripts/rehearsal/m3/run --simulate-delivery
scripts/rehearsal/m3/run --recovery
scripts/rehearsal/m3/run --journey
```

The runner creates a random loopback PostgreSQL container with temporary storage, a temporary test certificate, and isolated issuer and adapter credentials. The original modes seed two disposable owners and a fresh synthetic session. It uses the actual management service with no mail provider. SQLite stays in memory except for the recovery run, which opens a private temporary database so it can reopen the same state after a restart. The journey starts with an empty management database. Use the management browser tests separately for additional account recovery and revocation cases.

## M4 signup through renewal

Run `scripts/rehearsal/m3/run --journey` after building both browser apps. This mode uses Chrome, the real local Gate roles and Management, disposable virtual authenticators, two distinct signed serial fixtures and two WSS connections. Verification codes go only to a short-lived private test directory. No operator login, external mail or real serial chooser is used.

1. Start anonymously. Check that no account, mail or grant exists before signup work completes. Reject an early email submission, a competing recipient and reuse of the spent grant. Complete verification, enroll a passkey, sign out and sign in again. The fleet must be empty.
1. Pair each simulated device after a fresh passkey prompt. Check authenticated samples and CSV data. Refuse a signature from the wrong device.
1. Renew from the owner dashboard. Lose the committed redemption response in the browser, reconcile the same receipt, reject replay and verify a single 30-day extension with both original devices still reporting.
1. Repeat signup in a separate browser context. Verify this account cannot see the first account’s fleet, receipt or exported samples, or claim a device with an existing owner. On a management build with the account export route, also verify both accounts’ exported device, history and receipt scope.

Each signup uses a distinct challenge, as does renewal. Each requires an actual CPU share at the isolated software target, 429 expected hashes of verified progress and an independent job payout check. Only then does the test request one synthetic threshold completion. Three such completions exercise the real redemption and callback paths. They provide no evidence of full-threshold work, physical USB selection, device performance or external mail delivery.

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

The isolated Linux guest also supports a dedicated `--interruption` drill. It observes 429 expected hashes on a single simulated worker, waits for its active telemetry, then stops the two disposable Gate Authority and adapter processes. It checks that the four listeners close, the signed lease returns to baseline without renewal, both reporters stay online, and no pass, redemption, receipt or subscription extension results. This mode forbids synthetic completion. Run the independent pool test separately.

The guest restore mode has two additional checks. On a candidate with the newer passkey ledger, the first retry runs the pinned predecessor’s renewal transaction on the migrated store. Its acknowledgement is lost and the candidate must confirm the exact receipt on the next retry. This exercises a receiver transition only. A complete release rollback remains a separate operation.

Only the isolated guest removes its original databases after the encrypted cutoff is verified and before restoring the four fresh stores. This requires its private temporary filesystem, loopback-only networking, regtest marker, fresh cluster, matching database ownership and fixed disposable database names. The local runner always disables guest mode. Its restore generates fresh copies in the disposable cluster and reports `originalStoresRemoved: false`. In both modes `cutoffAgeMs` measures time from the start of final capture to the start of restoration. The harness also compares the identity ledgers when present.

The independence mode requires the matching Hydrapool fork’s P1 coordinator support, a locked local build and the tools in its `scripts/p1/README.md`. The child owns a fresh pruned Bitcoin Core regtest instance, a separate ordinary pool and two direct clients. The coordinator waits for validated jobs, stops only the disposable Authority and adapter, verifies their four listeners have closed, and requires a confirmed block. After restart the same clients confirm a second block without reconnecting. The ordinary clients never receive Gate or fleet credentials. Browser renewals then prove the restarted roles are usable.
