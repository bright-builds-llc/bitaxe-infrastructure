# Offline day rehearsal

Run `scripts/pool-stats/day/rehearse` from the infrastructure root with Node 24, Git, Bun and Chrome. Use the sibling Hydrapool P1 checkout containing the pinned revision and the dashboard checkout with its locked dependencies already installed. The command reads local Git objects only. It creates a new owner-only directory in the ignored task area. No cloud credentials, actual payout addresses, miner or public endpoint are required.

## Exercise

1. Generate 5,763 synthetic observations, with a small timestamp jitter and assigned difficulty changing between 512, 4,096 and 8,192. Each input is written by atomic rename with restricted permissions. Use Hydrapool's pinned ordinary reader, validator and SQLite history implementation. Close and reopen the database halfway through.
1. Validate every field of the serialized five-file publication before making it available to a loopback server. Verify a fresh request signed with a disposable test key for each publication. The local verifier checks policy scope, signature, algorithm and expiry. Unsigned, expired and invalid requests must be denied. The example distribution name is never resolved.
1. Record the original six counters and publication receipts separately from the HTTP response receipts. Duplicate cache hits must not increase the count. Reconcile hashes, timestamps, assigned work, five-minute and hourly estimates, and hourly share counts. An unsuccessful attempt invalidates its journal. The live CLI must reject a simulation, even if its synthetic timestamps span a full day.
1. Open the final wrapped bundle in the dashboard's intercepted offline Chrome test. The explicit fixture label stays visible. Verify desktop and phone layouts, charts, counters and CSV output, wrong-network refusal, stale readings, lost access and recovery. The test reads only the five aggregate projections. It never sends a request to an AWS distribution.

## Evidence boundaries

The run uses a simulated clock. The 250 ms publication delay and 1,000 ms read age are test inputs, not performance measurements. The fixture envelope and both journals carry `fixture: true`. Keep those markers. Never send a generated bundle to an origin, relabel a fixture or count this run as live qualification.

`hostRecorder` expects the pinned ordinary module, independently reviewed effective limits, a fresh dedicated store and a serialized publisher callback that returns true only after an atomic write. `edgeRecorder` expects an independent signed request function returning the actual HTTP response. The optional clock is for fixtures only. With no clock override, callers use wall and monotonic time. Persist each side privately and independently. A failed attempt requires a new capture. The rehearsal intentionally includes no AWS publisher credentials, provisioning or activation path.

For live qualification, first verify a dedicated source, an independently checked tip and approved payout settings during a separately authorized window. Connect the two recorders to independent trusted processes and the private transport. Use real time and the [day comparison](../README.md#compare-a-private-day-before-public-cutover). The comparator alone does not prove routing, origin or operator approval.

## Independent recording and interruption

Run `node scripts/pool-stats/day/independent.mjs` for a separate one-minute control. It starts a source poller and a signed viewer poller 2.3 seconds apart. Both use real elapsed time and synthetic samples. It deliberately interrupts collection after five observations. The expected result is two protected partial logs, with matching digests and no completed day journal.

`captureDay` in `capture.mjs` runs one role per process. Supply a new recorder, its own existing owner-only directory, an optional abort signal and an asynchronous `read` function. For a writer, return `[validatedSource, store]` using the pinned private reader and a new dedicated SQLite store. For a viewer, return `[]`. Its recorder makes independent signed GETs. Use bounded transport timeouts and a single writer. Bring the viewer up as soon as the first successful publication is available. It must observe that first generation before the second one. A late start fails immediately.

A successful new observation is appended and flushed to the role's private `.partial` file before polling again. Duplicates do not count. Each side stops independently at 5,763 unique observations. Each checks the recorded contents against its in-memory journal and requires at least 24 hours on all three clocks before making the final JSON visible without replacing existing evidence. Validate the two completed reports together with the separate comparison command. Never concatenate partial captures, reuse a working directory or count the one-minute control toward a live qualification.
