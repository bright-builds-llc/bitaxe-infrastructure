# Separate operator and viewer access

Use `scripts/staging/operator` from the infrastructure checkout. It addresses the `Firewall` resource of `bitaxe-staging-regtest` in Ohio. Set `VIEWER_IPV4` privately to the viewer's current public IPv4 address, without a CIDR suffix. The viewer and operator must have different egress addresses. The firewall cannot distinguish clients sharing one public IP.

| Command                                 | Inbound TCP granted or removed                  |
| --------------------------------------- | ----------------------------------------------- |
| `scripts/staging/operator open`         | Current operator IPv4 /32 on 443, 3333 and 3334 |
| `scripts/staging/operator viewer-open`  | Viewer IPv4 /32 on 443 only                     |
| `scripts/staging/operator close`        | Remove only the operator's grants               |
| `scripts/staging/operator viewer-close` | Remove only the viewer's grant                  |
| `scripts/staging/operator close-all`    | Remove both managed roles                       |

HTTPS access includes the web and WebSocket services on port 443. Account authentication and device authorization still apply. The command never grants the viewer Stratum ports, SSH, RPC or a CIDR range broader than /32. The operator address comes from the IPv4 discovery endpoint. Viewer actions skip this lookup.

Change one role at a time. A repeated open with the same settings is a no-op. Rotating an address removes the old grants for that role first. A failed open can leave that role closed. The script attempts to remove any incomplete authorization and reports unconfirmed cleanup. Repeat the matching close command and review access after failures. A network interruption can prevent cleanup.

Close viewer access immediately after the demonstration. Run `close-all` before stopping the regtest host. Security group rules outlive the instance's running state. Only managed ingress rules with the corresponding exact role descriptions are removed. The script refuses an open if another IPv4 rule is broader than /32 or already grants the requested address.

## Offline checks

Run `node --test scripts/preflight/access.test.mjs` with Node 24, Bash and jq. Tests build a temporary command path with mock AWS CLI and mock IP lookup, then exercise the actual shell entry point against disposable state. They make no AWS calls and require no credentials.
