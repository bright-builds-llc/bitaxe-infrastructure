# Isolated account renewal verifier

The [reject-all transport test](pool.md) remains the default. The separate renewal profile acknowledges valid Stratum shares against synthetic work. It has no Bitcoin RPC client, block submission path, wallet or forwarding target. It grants no service itself. The Gate adapter must independently verify and deliver each result. Only a redeemed renewal pass and a committed management receipt establish an extension.

## Software verification

Run these from the infrastructure root with Node 24 and Bun.

```bash
node --test scripts/preflight/pool*.test.mjs scripts/preflight/transport.test.mjs
bun test scripts/preflight/pool-earned.test.mjs scripts/preflight/pool-gated.test.mjs
```

The transport tests use a temporary directory with command doubles for the host, Docker, Bitcoin Core and network tools. They do not contact AWS. The separate `pool-earned-software.mjs` module starts an ephemeral loopback listener with difficulty 0.0000001. A valid share contributes 429 expected hashes. The software run ends after eight shares or two minutes. Its 3,432 expected hashes cannot satisfy a renewal. The matching Gate tests in `src/stratum_v1/target/renewal_tests.rs` independently check the same rolled header, an invalid nonce and the expected work at all three targets.

The deployed Bun entry point excludes that software module. Never attach physical miners to a software test pool. Never inject a threshold result or modify a progress row to claim earned service.

## Private regtest profile for later supervision

Use only with a separately approved, isolated regtest deployment, a verified current image and no ordinary mining clients. Keep managed ingress closed during switching. Prepare management with `BWG_PREPARE_RENEWAL=1` on the regtest host, then deploy the matching Gate services. Use local mail. The ordinary reference service keeps new renewals disabled while retaining callback delivery.

The commands below select a profile. They do not open ingress. Run only one profile at a time and close it before switching.

| Selection                                                         | Purpose                                                                           |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `scripts/preflight/transport open`                                | Current image, reject every share, no renewal page                                |
| `BWG_PREVIEW_PROFILE=historical scripts/preflight/transport open` | Original reject-all fixture with matching historical source, image and deployment |
| `BWG_EARNED_BOARD=601 scripts/preflight/transport earned`         | Gamma only, difficulty 512, 2,199,056,810,496 expected hashes per accepted share  |
| `BWG_EARNED_BOARD=205 scripts/preflight/transport earned`         | Ultra only, difficulty 256, 1,099,528,405,248 expected hashes per accepted share  |

The operator runner checks the page, live signer, deployed Gate revision and bundle digest. The host stops the ordinary CPU pool before switching the adapter. Only the earned preview starts a temporary reference service with new renewals enabled. The TLS listener stays behind the restricted ingress. The verifier binds only to `127.0.0.1:3341` and expects the approved miner's test address and a fresh adapter credential generated on the host. Never include the credential, test destinations or raw environment in evidence.

The verifier requires the read-only regtest marker and two distinct, checksum-valid regtest addresses matching the scripts validated on the host. Each job uses a null parent, non-genesis coinbase, hard network bits `17010000` and a fresh random commitment. Simulated amounts follow the single 97.9% / 2.1% split with no other positive outputs. Jobs expire on disconnect or process stop. The verifier accepts one connection at a time, eight per run, up to eight submissions per second, 512 requests and 128 KiB per connection, with a 60-second idle limit and a 15-minute process deadline.

## Reconciliation and shutdown

Use a fresh preview for one account attempt. Reconnects during that attempt share a single budget. The verifier stops accepting work at the first share that reaches 2^46 expected hashes. It closes its listener and ignores further submissions immediately. The last connection stays open until the peer closes, the original deadline arrives or ten seconds elapse, whichever comes first. This gives the adapter time to deliver the last event before a disconnect ends the lease. This takes 32 Gamma shares or 64 Ultra shares. No surplus carries forward. Check the private host's `runtime/preview-report.json` for counts and expected hashes. Reconcile them with the adapter, Authority, account expiry and receipt before reporting success. A mismatch, timeout or partial result is inconclusive.

After verified worker restoration, run `scripts/preflight/transport close`. This closes managed ingress, removes temporary containers, restores delivery with renewal starts disabled and checks for unexpired renewal challenges or Stratum credentials before restarting the ordinary CPU services. Allow up to roughly 16 minutes. A failed expiry check leaves the preview marker and ordinary services stopped. Resolve the cause and repeat the close command. Never remove the marker manually or reopen access while cleanup is incomplete. Confirm health behind closed ingress, then park regtest.
