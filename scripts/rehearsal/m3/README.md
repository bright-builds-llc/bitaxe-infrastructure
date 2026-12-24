# Gate and fleet software regression

Use disposable identities and loopback services only. Neither command opens ingress, reads an operator session, sends email, uses a serial device or contacts a pool. Keep the existing AWS hosts parked for this rehearsal.

## Prerequisites

Use Node 24, Chrome, Bun, Docker, Rust, jq, OpenSSL 3 and the PostgreSQL client tools. Prepare the sibling Gate and management checkouts with their locked dependencies. The current profile expects the two signed capabilities, public lease verification key and image archive from the [operator preflight](../../preflight/README.md). Only the simulated serial fixture gets a temporary signer. The installed image stays unchanged.

Run from the infrastructure checkout. Use the pinned Gate revision. Build once before running the tests.

```bash
(cd ../bitaxe-turnstile-system && bun install --frozen-lockfile && cargo build --locked --bins && bun run build:browser)
(cd ../bitaxe-worker-management && bun install --frozen-lockfile)
scripts/rehearsal/m3/run
scripts/rehearsal/m3/run --simulate-delivery
```

The runner creates a random loopback PostgreSQL container with temporary storage, a temporary test certificate, isolated issuer and adapter credentials, two disposable enrolled owners and a fresh synthetic session. It uses the actual management service with in-memory SQLite and no mail provider. Use the management browser test separately for email verification, the passkey ceremony, access transitions and revocation.

## Evidence boundaries

- The default run submits to the reject-all fixture. Each worker must obtain a lease extension, cancel, return to baseline and leave service dates unchanged. Two additional runs close the simulated serial port and withhold renewal while the simulated device clock continues. Check both reporters at the ten-second cadence.
- The delivery test sends one qualifying software share per worker to the [isolated verifier](../../preflight/pool-earned.md). The adapter independently verifies the share. The page and fleet progress channel must report 429 expected hashes and no extension. Only then does an ignored Rust test in the disposable cluster enqueue a marked, synthetic threshold event. The result tests proof redemption, recovery and account application only. It cannot establish a full earned term.
- The first simulated completion must add 30 days. The second drops the successful response at the local HTTPS proxy and must recover a second receipt without a third extension. Each original pass must be refused on replay. The browser checks the exact original reference before displaying success.
- Never compare the software target with physical elapsed time. Real board cooling, task headroom, device stop behavior and full-threshold work remain separate supervised checks. Keep the independent CPU rehearsal and its signup fixture disabled whenever a hardware preview is active.

The harness prints redacted counts and disposable UTC timestamps in milliseconds. Keep raw logs, session data, test secrets and device identifiers out of source control.
