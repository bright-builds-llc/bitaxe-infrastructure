# Private ordinary-pool delivery rehearsal

This bounded AWS rehearsal accepts a saved ordinary regtest session or live aggregate counters from a disposable local regtest. The replay and live outage modes also exercise a separate accelerated seven-day fixture. Endurance mode measures a continuous hour with publication enabled. No Lambda function has a URL or scheduled trigger. The operator invokes both functions with IAM credentials. No DNS, public CloudFront distribution, live mining host or production bucket is changed.

For the full Linux host, persistent collector and signed CloudFront exercise, follow the [private hosted regtest](hosted/README.md). It has a separate lifecycle and needs no running pilot instance.

## Production source qualification

The [node and ordinary source checks](qualification/README.md) cover private node readiness, reviewed inputs, dedicated state, runtime socket ownership and fresh exports. The isolated Linux rehearsal tests the routing checks with real regtest processes. It leaves the AWS pool and public dashboard disabled.

## Read-only mainnet preflight

Run `node scripts/pool-stats/parked.mjs` from the infrastructure root before planning a private mainnet sync. It checks the existing Ohio staging budget alerts and compares the mainnet stack resources with EC2, EBS, IAM and the public staging zone. The command accepts no target overrides. It reads cloud inventory without starting a host, sending an SSM command, or changing DNS. It prints a redacted result and exits nonzero on drift or missing evidence. The check is for the existing parked stack with its 200 GiB encrypted gp3 root. The disk is deleted on termination. Stop the instance to retain it.

A passing result describes the parked host only. It cannot establish free disk space, Bitcoin Core synchronization, pool configuration or payout readiness. The tagged budget sends alerts and does not stop spending. The normal `scripts/staging/power start` path **publishes DNS**. Keep that path out of a private node sync. Leave the disabled mainnet templates in place until there is a separate operating decision. A node sync does not authorize activating Hydrapool, admitting miners or publishing statistics.

## Node-only sync window

The optional operator command `node scripts/pool-stats/sync.mjs` defaults to a read-only plan. The [private sync procedure](sync/README.md) covers the separate, billable window. Leave the host parked until that window is authorized.

## Inputs and isolation

Use the Ohio staging account with its existing tagged project budget. The runner uses Bash, AWS CLI v2, Git, jq, OpenSSL, zip, Node 24, Bun and Chrome. Check out the sibling P1 Hydrapool branch and the Degen Pool web client. Follow the retarget instructions in the pool checkout. For replay use a capture less than six days old containing a zero baseline and two accepted intervals with assigned work 2 then 1. The rehearsal rejects a disconnected capture before provisioning. Live mode starts with a new isolated source. It needs the five-file browser proof in the web checkout.

The private package contains the collector's pinned `history.mjs`, `ordinary.mjs` and `publish.mjs` modules plus the AWS adapter and stream builder. The operator projects just six timestamp and counter fields from the saved v3 stream. The adapter reconstructs the known regtest difficulty limits and substitutes a synthetic instance value. Replay validates at the recorded observation times. Live mode validates the source clock and process identity locally and checks freshness against the AWS clock. No addresses, original process identifiers, keys, raw Stratum messages or raw metrics belong in a request. The separate week is generated in the function at 15-second intervals.

## Run and verify

Run offline checks from the infrastructure root with `node --test scripts/pool-stats/*.test.mjs` and `shellcheck scripts/pool-stats/{run,teardown,hour-pool}`. Review the infrastructure, browser verification code and pinned input before starting. Run `scripts/pool-stats/run` for a temporary, billable rehearsal. It checks for the existing regtest environment, creates a uniquely tagged stack and records private control files under the ignored `.codex/tasks/` directory. Do not commit or share that directory.

### Live input

Use `scripts/pool-stats/run --live` for a new CPU run. Verify the matching Hydrapool build in `../hydrapool-p1-port/target/m4-publish/debug/hydrapool` first. The runner takes a clean copy of the pinned P1 scripts and pinned Gate helper into the private window. It starts Core and Hydrapool locally, with no AWS environment passed to the child. Only the local six-thread worker mines. The previous retarget archive is preserved. Plan for several minutes of AWS setup and cleanup plus a variable search time. The P1 verifier has a 30-minute deadline.

A local bridge checks the effective profile and network, removes identifiers, and sends one AWS invocation per new 15-second reading. The first zero baseline must be readable before the policy change. Both new shares must arrive while writes to the published prefix are denied. A new source process, a missed interval over 35 seconds or incorrect credit fails the rehearsal. The reader must retain the last complete publication through the outage. After each policy change, the runner updates the temporary collector description and waits for the new configuration. It counts only actual publication denials. A policy change alone did not immediately stop writes by the running function in the first live test.

### Continuous delivery

Use `scripts/pool-stats/run --endurance` with the same pinned inputs as `--live` and a web checkout supporting the `hour` proof. Keep the machine awake and connected for the hour plus setup and teardown. This mode uses a fresh private stack. It skips the outage and fixture phases. The same one-session worker mines two blocks. Core, Hydrapool and the reference SQLite collector keep running during the subsequent idle period.

The timer starts at the first verified readback. Source time, wall time between reads and a monotonic timer must each span at least an hour across at least 241 readings. Source intervals must be 10–20 seconds around the nominal 15 seconds. The runner rejects a readback older than 35 seconds or a gap above 35 seconds. Each live publication must match the five independently generated local JSON files byte for byte. A failed invocation ends the attempt. Start a new window for a retry.

The private `hour/` capture includes `observations.json` for checking the original rolling baselines even after they leave the 241-sample export. The browser proof recalculates both windows and every history bin. Only the five dashboard files are served. To inspect the saved hour, run `bun aws-rehearsal-view.ts DIRECTORY hour` from the web checkout with the absolute path of the private `hour/` directory.

### Outage acceptance checks

1. The collector loads the SQLite state into a fresh temporary directory per invocation. It checkpoints the closed database to private S3 before publishing. Only a new or matching checkpoint may be written. Keep invocations serial for each stream.
1. It commits all five projections as one generation in a single S3 object. The reader has access only to published generations. Check that it cannot read the existing checkpoint or write a test publication. An anonymous request for the published object must also fail.
1. A reviewed policy-only change denies new publication writes. The collector must persist the remaining acceptances while the reader continues to return the original generation.
1. After the denial is removed, a separate invocation recovers the checkpoint and republishes without receiving the lost input again. Compare all source counters, the rate and the two assigned-work changes. Replay a complete synthetic week in a separate stream.
1. Download only the published projections through the reader. Chrome on the operator machine exercises the archive interface against an ephemeral loopback origin. Check both resolutions, all four ranges, Activity, exact counters and isolation from external requests.

## Cleanup

The exit trap calls `scripts/pool-stats/teardown WINDOW`. If interrupted, use the exact window name printed at startup. Confirm any active CloudFormation operation has finished. The cleanup checks the stack's name, tags, physical bucket ownership and allowed key set before removing its own objects and stack. Investigate unexpected resources before retrying. Verify the stack is gone and check that both pilot hosts remain parked.

The live check covers continued local mining during the AWS publication outage. The accelerated week checks long windows without claiming seven days of uptime. The hour qualifies delivery from one local regtest source, including a quiet interval. Continuous checkpoint scaling, public edge caching and a hosted production source require separate checks. The Lambda adapter is a rehearsal tool. A live deployment still needs verified ordinary-only routing, a long-running collector, monitoring and a separate cutover decision.

## Compare a private day before public cutover

Start with the [offline day rehearsal](day/README.md). It runs on a local fixture with explicit simulation markers. The live checker rejects marked or interrupted captures.

`node scripts/pool-stats/compare-day.mjs HOST_JSON EDGE_JSON` compares two independently recorded, owner-only JSON files. The tool has no credentials, network calls or deployment action. Its output contains only aggregate counts and elapsed times. Keep both input journals private and preserve their origin separately. Matching files alone cannot establish that the operator used the intended source.

Both journals must identify `network` as `mainnet` and `mode` as `ordinary-solo`. Each side needs at least 5,761 matching observations at approximately 15-second intervals. The source clock, each wall-clock receipt series and both monotonic clocks must each cover 24 hours. If a clock is slightly short, continue recording. Never pad or rescale time.

- The host journal contains `rows` with only `time`, `started`, `lastShare`, `accepted`, `best` and `difficulty`. The first three are epoch milliseconds. Counters use unsigned decimal strings. Include up to 361 preceding rows in `history` for the first rolling baselines if the collector was already running. Parallel `receipts` contain `source` (the same sample time), `at` (upload completion), `monotonic`, `published` and `sha256`.
- The edge journal contains `receipts` with `time`, `readAt`, `monotonic`, `sha256` and the observed latest `sample` including `rate`, `trend` and `shares`. Record the first authenticated read of each distinct generation. Use milliseconds and the lowercase SHA-256 digest of the complete uncompressed publication on both sides.

The comparison rejects discontinuities, expired readings, denied writes, digest mismatches and divergence from the original counters or either rolling window. A private regtest is never eligible, even if its capture lasts a day. The fixture tests exercise the comparison logic and do not count as mainnet evidence.
