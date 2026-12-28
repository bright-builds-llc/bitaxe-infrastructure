# Private M4 qualification

Use a reviewed copy of the coordination repository’s `docs/evidence/m4-candidate.json`. The manifest establishes a comparison point for the existing private regtest deployment. It does not authorize deployment, distribution or a change of network. Protect the manifest independently of the files being checked.

## Rebuild the offline inputs

Use six existing local clones and a **new** output directory. The checkout names come from the workspace guide. The pool clones must include the P1 commits and the older AWS build commit. Install Git, Python 3.11 or later, jq, Node 24 and Bun 1.4.2. Supply the previously admitted private firmware archive separately. No private signing material is required.

From `bitaxe-projects` run the following commands.

```bash
manifest=docs/evidence/m4-candidate.json
workspace=.codex/m4-clean
archive=../bitaxe-esp-miner-c/build/m2/relay-a3dcac6c
../bitaxe-infrastructure/scripts/release/prepare "$manifest" .. "$workspace"
just candidate "$workspace" "$archive"
```

Preparation creates detached clones sharing Git objects with their local sources. Keep those sources available and avoid pruning them during verification. Only run builds from reviewed commits. Use local frozen dependency installs. Symlinking an existing dependency directory can change paths in emitted JavaScript. The local dashboard uses the source commit timestamp for repeatability. The hosted dashboard has its own build timestamp and digest.

The verifier checks all six revisions and clean checkouts, dependency locks, Gate migration trees, the action vector, the four direct and six resolved pool dependencies, the staged build selectors, 14 firmware files, the embedded ELF digest and both web builds. The only allowed differences between the selected pool and staged pool are the three named harness and CI files. Check signed capabilities and the live lease key separately using the [existing admission procedure](../preflight/README.md).

A local success explicitly reports `runtime: unchecked`. The firmware archive and local browser bytes say nothing about which image is installed or served. Stop on a mismatch and identify the producer. Never update a pin merely to accept unexpected bytes.

## Compare a running private deployment

Use an already approved, closed regtest window. Verify the cost allocation tag, monthly budget, notification recipients, closed ingress and normal service health first. The collector runs inside the regtest host through the existing operator tool. It does not start services or read a user account.

```bash
infra=../bitaxe-infrastructure
"$infra/scripts/staging/budget" check
umask 077
runtime=$(mktemp)
"$infra/scripts/staging/host" regtest < "$infra/scripts/release/collect-regtest" > "$runtime"
python3 -B "$infra/scripts/release/verify.py" "$manifest" "$workspace" "$archive" --runtime "$runtime"
```

Check the collector exit status before comparing. Supply a private `BUDGET_INBOX` to require a matching email subscriber at every threshold. Keep the scope, key versions, collection time and deployment inventory with the operator. The collector compares running image IDs, installed Linux binaries, both served browser bundles and selected role settings. A match is point-in-time evidence from a trusted operator session. A saved report cannot prove freshness. Recollect after a change. Return the host to its prior state when the window ends.

## Tests

Run `python3 -B -m unittest discover -s scripts/release`, ShellCheck and the [joined rehearsals](../rehearsal/m3/README.md). The unit tests use synthetic files, temporary Git repositories and CLI doubles. They never make cloud calls.
