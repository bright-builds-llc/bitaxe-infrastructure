# Private installation rehearsal

This step runs locally with a new directory for every installation. It never starts EC2, installs units into systemd, enables networking, launches Hydrapool or admits miners. The only process started by the isolated rehearsal is a disposable Bitcoin Core node and its local probes.

## Inputs and trust

1. Choose a fresh release directory under a canonical, operator-owned directory with mode 0700 outside Git. Use absolute paths. The release directory itself must not exist. Put the [draft plan](README.md#2-prepare-a-disabled-deployment-draft) and review in separate owner-only files outside the release. Set the plan's `root` to the future release directory followed by `/state`.
1. [Prepare the disabled draft](README.md#2-prepare-a-disabled-deployment-draft) and review both configuration files independently. Check payout addresses against the wallet review using the [offline check](README.md#4-check-the-v1-payout-offline). For this step only, the review's `config` can point to the draft TOML. Keep the approved digest unchanged for the installed copy.
1. Prepare the [host review](README.md#3-check-the-profile-and-closed-runtime) with `config` ending in `/state/pool.toml` and `export` ending in `/state/export` under the same release. The two different, prepositioned binaries must be executable and match their reviewed hashes. Add the following fields.

| Field               | Meaning                                                                                   |
| ------------------- | ----------------------------------------------------------------------------------------- |
| `policy`            | `degen-pool-v1`                                                                           |
| `coreConfigSha256`  | Reviewed digest of the disabled node configuration including loopback block notifications |
| `startAt`, `stopAt` | Integer UTC Unix seconds from an independently agreed window, at most 72 hours apart      |

The review file is trusted operator input. The installer cannot authenticate the approver or prove address ownership. A candidate's own manifest is insufficient. The 72-hour limit follows the existing private sync safeguard and grants no running time.

## Install and retire

From this directory, run each command at the appropriate stage.

```bash
python3 -B install_window.py install "$REVIEW_JSON" "$DRAFT_DIRECTORY"
python3 -B install_window.py check "$REVIEW_JSON"
python3 -B install_window.py retire "$REVIEW_JSON"
```

- **Install** checks both configurations and binaries, then creates private copies of the configurations and a disabled timer. It writes the review receipt last. Installation can precede the window. A partial installation has no valid receipt. Preserve it for diagnosis and choose a fresh directory.
- **Check** requires the window to be open. It checks the receipt, binaries, profiles, timer and unused state. A passing check only establishes readiness for an offline rehearsal.
- **Retire** marks the release unusable and requests rollback from a running rehearsal supervisor. This works after expiry and can be repeated. It does not wait for shutdown or signal a PID taken from a file. Verify the supervisor result separately. Preserve the installation and chain data. To retry, install the independently reviewed configuration in a new directory and repeat the checks. Never remove a claim or retirement marker to force reuse.

The supervisor claims each release once, measures time against the fixed UTC cutoff and a monotonic budget, and stops its own child on deadline, rollback or failed startup. It sends termination first and allows 30 seconds for cleanup. Forced termination is reported as a failure. A supervisor crash leaves the claim in place. The foreground supervisor alone cannot guarantee host shutdown after a crash or reboot.

The disabled [systemd timer](https://www.freedesktop.org/software/systemd/man/latest/systemd.timer.html) targets host poweroff at the fixed UTC instant. **Do not arm it on a workstation.** No privileged handoff is implemented here. Before a real window, require separate authorization, verify EC2 guest shutdown means stop, arm and verify an independent deadline, check the live tip against an independent source and repeat closed runtime and payout checks. Do not reuse the earlier sync approval.

## Repeat the offline proof

Run `python3 -B -m unittest test_window` for synthetic installation and failure cases. For real process checks use `./rehearse-window "$WORK"` with the absolute build directory from [the isolated source rehearsal](README.md#5-reproduce-without-aws). It requires the local Docker image identified by `runtime-id`, the pinned Core archive and the prior Hydrapool build in `out/`. It performs no image pull. The fixture derives binary hashes locally for testing only.

The networkless container runs as a non-root user. It checks for loopback-only connectivity, validates the Core archive, starts at genesis and verifies zero peers and the private block notification endpoint. It runs one timed stop and one early rollback. Each verifies a clean exit, retained disposable chainstate and rejection of a subsequent start. Temporary data disappears with the rehearsal. This does not exercise the parked disk, real wallet destinations, a live chain tip or the EC2 shutdown path.
