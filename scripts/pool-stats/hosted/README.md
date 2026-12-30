# Private hosted ordinary regtest

This operator-run rehearsal creates a separate EC2 host and CloudFront distribution in the staging account. The public site and pilot hosts stay separate. The production build has no private URL, signing key or cookie. Do not open ingress, deploy a production alias or commit the work directory.

## Scope and prerequisites

- Use a checkout of the infrastructure, Hydrapool P1, Gate helper and dashboard repositories in their normal sibling locations. The pool and Gate inputs are Git archives at the revisions in `launch` and `start-sessions`. The dashboard checkout must support the [private bundle and browser check](https://github.com/bright-builds-llc/degen-pool-web).
- Use the Ohio staging account, its project budget, a default VPC with an outbound-capable default subnet, IAM, S3, CloudFormation, EC2 and CloudFront access. The host is billable. It uses a single c7i.2xlarge, a temporary public IPv4 address for outbound traffic, an encrypted 50 GiB gp3 volume, required IMDSv2 and an empty inbound security group. A guest shutdown timer requests termination after 210 minutes. It is a backstop for the initial boot. Verify termination explicitly, especially after a reboot.
- Use Bash, Git, AWS CLI v2, jq, tar, OpenSSL, Node 24, Bun and Chrome. Keep the operator computer awake with working AWS credentials for provisioning, the retarget test, the full hour and cleanup. Expect Linux compilation and real proof-of-work times to vary. A failed attempt does not count toward a later hour.
- The publisher has access to three operator inputs and can write only the aggregate bundle and two private evidence objects. The operator controls the startup archives. The host cannot publish dashboard assets. The regtest child runs without AWS credentials in its own network namespace. It checks the network via netlink, accepts loopback only, checks the Core archive digest and starts an independent regtest wallet. No Gate process runs. Both scaling and difficulty bypass are disabled.

The Linux worker uses the distribution's Nettle SHA-256 library through a fixture-only platform adapter. The package comes from [Ubuntu Noble](https://packages.ubuntu.com/noble/nettle-dev). The guest compares a standard digest with OpenSSL before starting. Job construction, the two assigned targets, deadlines and independent Core confirmations stay in the pinned harness.

## Operator sequence

From this directory, run `./launch`. It prints the window name. Set `work` to the absolute directory with that name under the infrastructure checkout's ignored `.codex/tasks/`. Keep it private. Run each command once, checking its exit status before continuing.

```bash
./deploy-edge "$work"
./publish-site "$work"
node viewer.mjs "$work" site
```

The host builds in parallel. Check the private `proof/status.json` in the bucket identified by the stack's Bucket output. Wait for `ready`. Use `./verify "$work" outage` to send the isolated session package. A separate 40,561-observation retention test runs before mining. It must retain 40,321 rows at a 15-second cadence across seven days, pass the SQLite integrity check, reopen, and reproduce both estimates. Fixture data never enters the publication.

The publisher closes its S3 connection before each new publication. An existing connection continued to accept updates after a fresh request was denied in the first hosted trial. A policy update alone never counts as a successful suspension.

The outage check verifies the signed site and statistics, rejects anonymous, invalid and expired viewer credentials, and denies signed access to private operator paths. It then attaches a temporary explicit denial for only the publication key. Confirm actual denied writes, an unchanged edge generation, delayed UI, both accepted blocks, collector restart against the original SQLite file, and a fresh recovered generation. The `follow` option is for an already launched capacity test before the first publication, with no denial active. It does not upload a second package.

Use `./verify "$work" hour` after the successful outage check. The operator starts a fresh ordinary pool and verifies each signed edge generation for more than an hour. The worker stops after the two-block retarget. The source, collector, uploader and edge observer keep running through the quiet interval. The operator verifies the host's SHA-256 receipt for every bundle, checks cadence on three clocks, rebuilds all five final projections independently, then verifies the live and archived dashboard. An observation gap fails the run.

For a separate viewer recovery check while the hour is running, use the following pipeline from this directory. The test removes only one browser context's cookies, checks the actual HTTP 403 and retained counters, and restores access on the next poll. The independent edge observer must remain healthy.

```bash
node viewer.mjs "$work" browser | (cd ../../../../degen-pool-web && bun edge-recovery.ts)
```

## Access and cleanup

CloudFront [trusted key groups](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-trusted-signers.html) protect the entire site. The viewer creates short-lived [signed cookies](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-setting-signed-cookie-custom-policy.html) with the temporary RSA key. Pipe browser credentials directly into the proof tool. Never print them. [Origin access control](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html) allows this distribution to read only the site shell, assets and one atomic JSON bundle. Each generation includes the latest ordinary stream and all four histories. CloudFront may cache it for three seconds. Browser responses are marked private and no-store.

After success or failure, run `./destroy "$work"`. The command checks window names, tags, stack ownership, instance group and allowed objects. Wait for any in-progress stack operation to finish before cleanup. Verify both stacks were deleted, the host terminated, its disk was deleted, the key group, distribution and origin access control disappeared, and the original pilot hosts remain stopped. If launch fails before stack creation, check CloudFormation events and inventory before taking any recovery action.
