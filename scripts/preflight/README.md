# Private board software preflight

This is an operator-only rehearsal on an idle AWS regtest stack. It exercises the signed Gate and browser using a simulated serial interface. No command here flashes a miner. Do not use a physical worker for the software rehearsal.

See the [isolated renewal verifier](pool-earned.md) for bounded non-paying work and the [software regression](../rehearsal/m3/README.md) for an offline check using two simulated workers.

## Which backend to use

The [CPU enrollment test](../rehearsal/README.md) uses easy Bitcoin regtest blocks and scaled share difficulty. Keep it away from ASICs. The firmware considers both the network target and the assigned share target. Raising only the share difficulty still leaves the easy block target active.

The [transport fixture](pool.md) offers one synthetic job per authorized connection behind the Gate TLS listener. It uses a null parent, hard network target and difficulty 4096. Its coinbase encodes the two private test scripts and a 210 basis point service share. There is no block submission path or work credit. All submissions are rejected. A separate localhost fixture tests certificate failures and interruption.

At the nominal 1.2 TH/s and 0.5 TH/s rates, difficulty 4096 corresponds to about 0.068 and 0.028 expected qualifying shares per second respectively. These estimates use hashrate divided by difficulty times 2^32 in the denominator. Measure actual device behavior separately. The fixture enforces a one-minute socket deadline, eight sessions and a ten-minute process deadline.

## Prerequisites

Use the [Ohio staging runbook](../../README.md), with the default CPU services healthy and no other operators or devices connected. Start only regtest. Keep ingress closed until the test profile is ready. Use the sibling checkouts and commits in the [compatibility record](https://github.com/bright-builds-llc/bitaxe-projects/blob/main/docs/compatibility.md#private-staging-candidate). This rehearsal uses Chrome, Node 24, Bun 1.4.2, the management checkout's locked Playwright installation and ESP-IDF v6.1 for the build.

```bash
scripts/staging/power start regtest
scripts/staging/host regtest <scripts/staging/health
scripts/staging/host regtest <scripts/staging/isolation
```

## First build only

The isolated test signer stays inside the AWS authority. Only its public verification key comes back. Keep the original update authority and signed board capabilities byte-for-byte. A different key, capability, source or relay host requires revalidation. The generated image is private test material and has no live authorization.

```bash
mkdir -p .codex/preflight
scripts/staging/host regtest <scripts/preflight/public-lease >.codex/preflight/lease.json
scripts/preflight/prepare-trust
source ~/esp/v6.1/esp-idf/export.sh
scripts/preflight/build-test-image
```

Check the archive in the firmware checkout under `build/m2/isolated-preflight`. The build requires a clean pinned source clone. An optional first argument supplies the previously verified dependency lock. Keep the archive, including its public trust inputs and SHA256SUMS. The scripts refuse to overwrite existing trust or build outputs. If the signer changes, retain the old material separately and rebuild.

## Physical fleet image revisions

The original transport image did not start its monitoring task on the physical boards. For reproducible relay builds, set `BWG_TEST_BOARD` only for the build command. Reuse the approved public inputs from the same staging deployment. The optional lock argument points to the saved ESP-IDF dependency lock.

```bash
BWG_TEST_BOARD=601 scripts/preflight/build-test-image ../bitaxe-esp-miner-c/build/m2/isolated-preflight/dependencies.lock
```

Set `BWG_TEST_BOARD` to either `601` or `205` and build once. Both models use `a3dcac6c` with the same signed board capabilities and the shared archive `build/m2/relay-a3dcac6c`. Select the specific board separately when installing. The original Gamma build `b3b18c88` failed startup on Ultra, and the intermediate Ultra build `1a823d2b` could stall after a cold boot before TLS clock readiness. The current build retains immediate clock synchronization and handles a missing OLED transfer completion. The prior clock-only archive `29d40bce` is a recovery image and does not match this page. Check the actual rebuilt hashes. These commands build offline and do not install firmware. The browser transport rehearsal defaults to the shared relay image. Use `BWG_PREVIEW_PROFILE=historical` only with the archived transport build and matching Gate checkout and deployment at `058b913d`. Historical sessions cannot enable renewals.

## Repeatable browser rehearsal

This AWS procedure can admit physical reporters on the operator network. For software-only testing with paired boards nearby, use the [loopback regression](../rehearsal/m3/README.md) instead.

```bash
scripts/preflight/rehearse
scripts/staging/power stop regtest
```

The runner closes managed ingress, compares the current public signer to the image, checks both signed capabilities, and generates a page pinned to the source and ELF digest. It stops the CPU pool, adapter and front end. Temporary containers run the synthetic fixture, a separate adapter instance pinned to the fixture port and a preview page with a test warning. The pinned Gate image receives a markup correction so CSS honors hidden worker buttons. No public route serves simulation code.

The browser loads the real reference page after injecting an isolated Web Serial double. It requires that double before the Connect gesture. The simulator uses the archived board capabilities, commitment and public trust with a fixture identity. The runner checks the disclosed split, verifies an encrypted job, waits for a signed renewal, cancels and checks simulated restoration and release. It never submits shares.

On exit, the runner closes both access roles, removes the temporary services and restarts the CPU services behind closed ingress. After an interrupted run, use `scripts/preflight/transport close`, recheck health and stop the host. A fixture timeout does not restore the stack by itself. Never leave a miner configured for the shared staging endpoints when switching profiles.

## Separate supervised work

A later supervised transport session can use `scripts/preflight/transport open`, followed by `scripts/staging/operator open` only after the profile is healthy. Stop at any discrepancy. The preview requires the isolated regtest miner destination from the operator's private environment. The ordinary CPU endpoint stays offline. Before ending the session, verify the worker stopped and remove any staging pool configuration. Close the profile and stop the host. Do not restart a CPU rehearsal with a board connected or pointed at staging.

Enrollment and monitoring require a separate disposable account. A transport test cannot create one. Use a dedicated test mailbox and a passkey the operator retains. The scripted enrollment destroys its virtual authenticator. Review [viewer access](access.md) before the remote test. Live delivery, physical recovery, screen behavior, clock acquisition, cooling, actual share rate and real restoration require separate evidence.

## Offline verification

```bash
node --test scripts/preflight/*.test.mjs scripts/rehearsal/*.test.mjs
bun test scripts/preflight/pool-gated.test.mjs
shellcheck scripts/staging/* scripts/preflight/{build-test-image,pool-certificate,prepare-trust,probe,rehearse,public-lease,transport,transport-host}
```
