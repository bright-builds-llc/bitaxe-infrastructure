# Software preflight for miner transport

Both fixtures serve **synthetic, nonpaying work only**. Neither connects to a node, pool or Gate Authority. Both reject every share and grant no Gate credit. A null parent and non-genesis coinbase prevent the test job from extending a real chain. The fixed integer share difficulty is 4,096. Network bits are `17010000`. Never substitute a scaled CPU worker endpoint or easy regtest network target for a physical miner.

## Run the software checks

Use Node 24, Bash and OpenSSL 3.0 or later. The certificate helper takes an ephemeral key on stdin, with no key file. It uses a negative lifetime for OpenSSL 3.0 and explicit past dates when supported. The separate Gate backend tests also run under Bun.

```bash
node --test scripts/preflight/pool.test.mjs scripts/preflight/pool-gated.test.mjs
bun test scripts/preflight/pool-gated.test.mjs
```

## Direct TLS fixture

Run `node scripts/preflight/pool.mjs` for one local client. Add `--interrupt` to close the connection five seconds after job delivery. The first JSON line contains a loopback port and a temporary public certificate for localhost. Trust that certificate solely in the isolated client. Subscribe, then authorize with the fixed public test values `transport-test` and `x`. No production credentials are needed. The final line reports counts and the stop reason.

The listener accepts one connection and sends at most one job. It closes after 30 seconds total, including a five-second handshake allowance. Limits are 48 requests, 32 refused submissions, eight submissions per rolling second, 16 KiB total input and 1,024 characters per line. The only output in the coinbase is a zero-value `NOCREDIT` marker. The software payout verifier checks that this job is rejected by split admission. Use this listener for direct TLS and framing tests only.

## Behind the restricted regtest ingress

Use `bun scripts/preflight/pool-gated.mjs` in the isolated staging container. Require `BWG_SPLIT_NETWORK=regtest`, a read-only file mount at `/run/bwg-chain` containing `regtest`, and distinct test scripts `MINER_SCRIPT` and `SERVICE_SCRIPT`. Each script must be lowercase hex, `0014` followed by 40 digits. Only the CLI reads the deployment markers. The tests supply synthetic marker data.

The backend speaks plaintext on **127.0.0.1:3340** only. A restricted TLS ingress terminates the test connection, with the regtest Gate adapter forwarding only an explicitly isolated preflight session to this backend. Keep it unreachable from outside the host. Never route production work, live credentials or a real payout destination here. The fixture checks only the shape of authorization. The adapter owns authentication. A TCP probe consumes one of the eight connection slots.

Each authorized connection may receive one synthetic five-output job. The fixture encodes a 50 BTC test amount split at 210 basis points, followed by zero-value placeholder commitments. The output structure passes the software split check. It does not pass Bitcoin Core job admission or prove an actual payout. Limits are eight connections per process, 60 seconds per connection, ten minutes total, 64 requests per connection, eight submissions per rolling second, 32 KiB total input per connection and 2,048 characters per line. Stop the fixture after each supervised window and restore the previous route. Check locally that the listener closed.

## What remains to verify on a device

The tests cover software TLS rejection, framing, synthetic job delivery and interruption. They do not establish an ASIC rate, actual firmware certificate handling, mining restoration or Gate success. Before any separately authorized physical session, capture the baseline state and provide an independent stop control. Observe the device's status before and after interruption. A closed socket alone cannot prove restoration.

A fixed share difficulty alone cannot protect a physical miner from regtest `207fffff`. The reference firmware checks the Bitcoin target as well as the pool share target and submits on either condition. Many ASIC results would be treated as blocks even with the harder pool share target. Keep that real regtest endpoint for software workers.
