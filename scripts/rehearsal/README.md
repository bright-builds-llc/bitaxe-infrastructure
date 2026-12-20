# Browser enrollment against AWS regtest

This operator test runs local headless Chrome and a local TLS Stratum worker. It contacts only the configured regtest host. It uses a synthesized mailbox and disposable passkey. Run it only with an isolated regtest account and a test-only mailbox. It never connects to hardware, starts SSM commands or signs for a live wallet.

## Preparation

Install Node 24, Chrome and the locked dependencies of the sibling `bitaxe-worker-management` checkout. In the infrastructure checkout, prepare `.codex/rehearsal/` with mode 0700. Populate a mode 0600 `input.json` there from the operator's private runtime. Do not commit the file, print addresses or include any server credentials.

| Field            | Required value                                                             |
| ---------------- | -------------------------------------------------------------------------- |
| `minerAddress`   | The regtest wallet's miner destination, native v0 `bcrt1q`                 |
| `serviceAddress` | The separate service destination from the signed offer, native v0 `bcrt1q` |
| `email`          | An unused synthetic mailbox at `example.invalid`                           |

Start from a clean run directory. Existing `pending.json`, `mail-ready` or `code` files prevent a new attempt. Operator network access must cover the regtest HTTPS and gated Stratum endpoints. To use existing SSM forwarding sessions, set `REHEARSAL_HTTPS_PORT` and `REHEARSAL_STRATUM_PORT` to their local ports. These override the socket route only. The browser and TLS worker verify the original hostname, certificate and signed endpoint. Keep certificate verification enabled.

## Operator sequence

1. Validate the offline fixtures with `node --test scripts/rehearsal/worker.test.mjs`. Run `node scripts/rehearsal/enroll.mjs` when the staged application is ready. The runner uses the live reference page, opens a standard Worker challenge and checks the signed regtest offer and visible 97.90% / 2.10% terms before consent. It only accepts the standard 2^44 work requirement.
1. Wait for `pending.json`. It contains `challengeId` and `actionReference` and is written only after the CPU worker checks the first job's scripts and reward amounts, submits a real non-block share, receives acceptance and observes positive verified progress. Invoke the independent test-only threshold fixture on that exact challenge immediately. The runner waits for redemption for up to 240 seconds. An idle network connection may expire sooner.
1. Wait for `mail-ready`. Read the synthetic verification code from the private local test mailbox on the regtest host, scoped to the action reference. Atomically place only the eight digits in the local mode 0600 `code` file within 240 seconds. The runner consumes and removes it. The test never prints the code.
1. The runner checks email verification, registration of a virtual passkey, sign-out and a fresh passkey login. Record only its numeric and boolean result. The virtual authenticator is destroyed with the isolated browser. A later run needs a new synthetic email.

The threshold fixture contributes the final work. Report the real credited progress separately from that fixture. This is a test of the software journey, not a mainnet or hardware qualification. After a failure, preserve sanitized stage details and expire or retire test state before repeating. Keep all private files and logs outside version control.

## Combined AWS runner

From the infrastructure root, run `REHEARSAL_FLEET=1 scripts/rehearsal/aws-regtest` to orchestrate those steps. It requires a fresh run directory, the regtest chain marker, a synthetic address, local delivery and a positive credited share. It encrypts the synthetic code for the local process before SSM receives it. Fleet mode pairs two simulated miners, checks telemetry and CSV export, revokes one, verifies refused reconnection, checks continued telemetry from the second and revokes the second. Omit the flag to stop after passkey login.
