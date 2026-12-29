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

## M4 Gamma application trial

The opt-in `BWG_PREVIEW_PROFILE=m4-gamma` selects only the Gamma 601 on the private system-font build. It works only with `transport open` and the pinned reject-all backend. The M3 and historical profiles are unchanged. Never use this profile for earning, signup completion, an Ultra or the ordinary CPU backend.

Use a clean sibling Gate checkout at the revision pinned by `scripts/staging/build-gate`. Keep the firmware verifier from [86c58171](https://github.com/bright-builds-llc/bitaxe-esp-miner-c/commit/86c5817109bc76896720d67c78db0ee891bf835b) and the complete private `build/m4-offline-75de2736` workspace under the firmware checkout. The modified system-font source has its own offline commit. Preserve its clean `offline/` repository, `SOURCE.tar`, original build checkout, build products and 14-file archive. Use the independently reviewed [source and inventory pins](https://github.com/bright-builds-llc/bitaxe-projects/blob/0674084b994a1af0ee678b2d6c8d2ca4bdda12c5/docs/evidence/2026-12-28-m4-hardware-preflight.json). Do not substitute the public tooling revision for the app revision.

In an approved **closed** regtest window, after confirming the host, chain, release, no other sessions, closed ingress and health, run `BWG_PREVIEW_PROFILE=m4-gamma scripts/preflight/transport open`. This refreshes public trust inputs, verifies the offline source and both board capabilities, and switches the backend. It does not grant network access. Verify the actual served page through host loopback HTTPS. Require only `bitaxe-601`, the exact offline commit and ELF, no standard worker, the approved Gate bundle, no renewal page and no ordinary backend. If a check fails, leave ingress closed. Run `scripts/preflight/transport close`, verify normal service and park the host. Keep any generated pages and private material out of Git.

This check establishes software admission only. Physical acceptance requires separate supervision, a current identity check and a bounded session. Never use the ordinary three-port access command for this trial. Keep the scaled CPU port closed to hardware.

## M4 Ultra admission for the shared heartbeat build

Use `BWG_PREVIEW_PROFILE=m4-ultra` only for the Ultra 205 on the [verified heartbeat build](https://github.com/bright-builds-llc/bitaxe-projects/blob/89669a279105456c303b94f0a0af688e3aaeae51/docs/evidence/2026-12-29-heartbeat-alignment.json). Both physical boards can run the same image. The worker model, board revision and ID must all select the Ultra. The default, historical and original `m4-gamma` image pins stay separate.

The qualified firmware archive is under `build/heartbeat-arms/private` in the firmware checkout. Its exact build source lives in the clean `tree/` sibling, with its matching `SOURCE.tar` and `build/` alongside it. Preserve the full workspace. The local system-font commit, the corresponding public firmware tree and the later Wave-default revision are distinct. A display preference alone cannot identify an image.

Follow the same closed-window safeguards as the Gamma trial. Use a clean Gate checkout at the deployed revision, the private provenance verifier, Bun 1.4.2 and the archived public trust inputs. After checking the budget, network, host health and absence of other sessions, run `BWG_PREVIEW_PROFILE=m4-ultra scripts/preflight/transport open`. Check the served HTTPS page over host loopback before any supervised use. Require exactly `bitaxe-205`, the expected source commit and ELF, no standard worker or renewal page, and the isolated reject-all backend. Close with `scripts/preflight/transport close` and verify normal service and shutdown. No powered device is needed for this profile check.

The Ultra profile refuses earned mode. Keep the scaled CPU listener closed to both boards. A physical session requires a fresh registered-device and cooling check, owner supervision and separate activation of restricted access. Never infer display motion or pause-bar visibility from a reported setting.

## Gamma 601 heartbeat acceptance

The separate `m4-gamma-heartbeat` profile admits only the Gamma on the shared `3ad35c65` heartbeat image. It verifies the whole offline archive, both capability signatures and the cached public lease issuer before reducing the page to one worker. The existing Gamma and Ultra reject-all profiles keep their original pins. The legacy transport switch does not enable this profile.

With the clean pinned Gate checkout, heartbeat workspace and public trust inputs described above, run these offline checks from the infrastructure root.

```bash
BWG_PREVIEW_PROFILE=m4-gamma-heartbeat bun --no-env-file scripts/preflight/m4-archive-check.mjs
node --test scripts/preflight/profiles.test.mjs scripts/preflight/pool-earned.test.mjs
```

The archive check opens no listener. Its optional `--export` flag writes the [stripped public rehearsal inputs](../acceptance/README.md) to a new directory. It checks both actions and rejects an altered worker, image, update key, lease signer, origin, Gate revision, extra worker type or reused page. It cannot attest to a currently attached miner, deployed signer or served bundle.

For a dedicated acceptance run, supply the verified raw page to `m4Page(page, action)` with the single public Gate pass key generated by that run. The canonical page digest covers all other fields. The direct `page.mjs` producer requires `BWG_M4_ACTION=signup` or `BWG_M4_ACTION=renewal` when using this profile. Configure the Authority for that policy alone. The operator must separately verify the served bundle, active lease signer, approved TLS endpoint and selected board.

`listenM4` starts a fresh loopback verifier on an ephemeral port. Its first adapter connection owns the job. A connection probe consumes that opportunity. Generate a new random 32-byte password in hexadecimal for each action. Supply the dedicated adapter with the same password and two distinct regtest destinations. The adapter binds the worker to its challenge. Never send live credentials to a test fixture.

At difficulty 512 each accepted share credits 2,199,056,810,496 expected hashes. Signup crosses 2^44 at share 8. Renewal crosses 2^46 at share 32. The verifier rejects further work and allows ten seconds for final delivery, even near the 15-minute deadline. Check `verifyM4Report(action, stats)` and independently reconcile the matching adapter and Authority records. A local count alone cannot prove delivery or grant service. The socket tests use a scaled fixture for the final-reply and timeout paths. No scaled or synthetic completion is available through `listenM4`.
