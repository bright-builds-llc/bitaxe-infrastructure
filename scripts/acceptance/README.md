# One-worker M4 acceptance

Use the Gamma 601 heartbeat archive for a temporary work-only account. This profile has its own Gate processes, three PostgreSQL databases per action, separate verifier credentials, one fresh management store and a private mailbox. The owner keeps the original fleet and its device bindings. Pairing, revocation, remote commands and real mail are unavailable on the trial.

## Reproduce the closed software check

1. Prepare the [public inputs and offline archive](../preflight/README.md) beside a clean Gate checkout at `b1ba3562b62fc9c1da7b4ffc7b388982a5bacaf0`. The verified firmware source is the private `3ad35c65` heartbeat build. Use the verifier from the firmware checkout, a current public lease key and one public Gate pass key. No device is needed.
1. Run the following from the infrastructure checkout. Use a new export path. Review every source file in the bundle before using SSM. The encoded source will be retained in command history.
1. Use an authorized, closed, already running Ohio regtest host with the [pilot prerequisites](../pilot/README.md). Verify the paired runtime, budget, private access rules and automatic stop timer. Keep DNS unpublished. Run the final command only after reviewing the digest and archive. It never opens a firewall or changes the paired deployment.

```bash
umask 077
scratch=$(mktemp -d)
management=../bitaxe-worker-management
BWG_PREVIEW_PROFILE=m4-gamma-heartbeat bun --no-env-file scripts/preflight/m4-archive-check.mjs --export "$scratch/public"
digest=$(python3 -B scripts/pilot/pack.py "$scratch/public" "$scratch/input.tgz" --admission --candidate "$management")
mkdir "$scratch/review"
tar xzf "$scratch/input.tgz" -C "$scratch/review"
```

```bash
scripts/pilot/hosted --admission "$scratch/public" "$management" "$digest"
```

- `--components` runs management tests on Linux.
- `--admission` runs the real Gate roles, nginx, TLS Stratum, browser, Web Serial simulator and two virtual passkeys. A private relay stand-in must receive a WSS message without browser credentials. The ordinary regtest clients must confirm consecutive blocks across the preview. Both difficulty-512 sessions inspect the actual job, extend one lease and cancel with **no submissions**. The first signup leaves zero grants. A separate fixture under another directory creates a disposable owner using a CPU share and one synthetic completion. It permits a renewal check without claiming a physical signup. No synthetic completion is allowed in either hard job.
- `--sealed` builds the [operator image](Dockerfile) independently. Its default check has no host sockets, owner material, synthetic threshold executable, browser or software pool. It must refuse a generated signer, boot private roles with disposable keys, observe zero worker connections and remove both sockets. The check discards the image.

Verify teardown, compare the original pilot and shut down the host after the window. The checks never activate supervised mode.

## Future supervised deployment boundary

Keep this step closed until the release, recovery procedure, operator, source provenance and selected board are approved. Use an independently reviewed build of the operator image. The software test image cannot serve this role. Require the candidate source and public fixture digests, unchanged release binaries, live issuer and authorized test destinations to match the private record. Keep trial secrets out of build contexts and command histories.

- Use a nonroot, read-only container with no network, privileges, Docker socket, host data volumes or published ports. Give it private memory-backed `/tmp` storage. Permit the TLS proxy to reach only the two sockets under `/run/bitaxe-m4` by a dedicated group. Restrict operator input and mailbox storage separately. The `supervised` entry point requires an interactive private console, owner-only `/run/owner/window.json` with `leaseSeed`, `minerAddress`, `serviceAddress` and one lowercase `.invalid` recipient in `recipient`. Never transmit those values through SSM. A missing or mismatched signer blocks startup.
- The [route renderer](routes.mjs) supplies replacement locations for the approved HTTPS virtual host and the upstream for the existing encrypted Gate listener. Replace the old locations in full. Keep access logs disabled. Validate the rendered configuration off the active host. Reserve exact GET WebSocket upgrades on `/api/relay` for the unchanged pilot on loopback 8787. All other browser traffic must enter `browser.sock`. Preserve original Host and Origin. Bind encrypted Gate Stratum to `worker.sock` only. No fallback to an ordinary pool. Keep the ordinary service running independently and inaccessible to hardware. Do not use the legacy three-port operator grant or the legacy preview switch.
- Before considering a restricted physical window, check host routing, permissions and fallback behavior with ingress closed. Keep existing pilot browsers separate. Use a new browser profile. Require no exposure of ordinary mining, management callbacks, RPC or databases. Ensure rollback can restore the exact prior configuration without reconnecting live jobs to the scaled backend. This repository does not apply an nginx or security-group change automatically.

## One session, two independent actions

1. Require a fresh zeroed signup verifier, one advertised Gamma, one challenge and two approved distinct regtest addresses. Check the signed offer and actual job. A single upstream connection owns the verifier. A TLS connection to port 3334 can spend the only upstream connection even without a login or any application data. Run the ordinary health and isolation scripts before creating the socket directory or after removing it. Both refuse to run while `/run/bitaxe-m4` exists. During a trial, check the loaded route and socket permissions without connecting. If a probe has already consumed a session, discard that verifier and start a fresh window after reconciliation. Use `status` for aggregate counts. A second connection or a fresh action must never inherit unused work.
1. Check `mailbox` only after a consumed Gate pass. The operator command writes the transient code once to owner-only `/run/mail/verification`. Let the owner use it privately. Register the trial passkey, add an independent backup and sign in with the backup. Refer to the management checkout's `WORK-TRIAL.md` for the account boundary.
1. Require `confirm` to match events, fingerprints, one pass consumption and the original callback. Confirm physical restoration separately. At difficulty 512 the first complete share crossing 2^44 is share 8. The operator's `restored-renew` acknowledges cooldown and replaces only the trial Gate roles. A fresh challenge, signing keys, split credentials, databases and verifier are required. One 2^46 renewal takes 32 accepted shares and adds 30 days once.
1. Use `drain` to block new starts. Verify worker stop and account state separately. Keep outstanding callbacks and receipt reconciliation available. Preserve private evidence and resolve uncertainty before `close`. Storage is transient. Loss of the container cannot be treated as proof of settlement. Never repeat work to compensate for an uncertain response.
1. Restore service routing with access closed, check both original device bindings and prior receipts, then park compute and verify withdrawal of access and DNS. No physical enrollment, production delivery, distribution approval or external pilot follows from these checks.
