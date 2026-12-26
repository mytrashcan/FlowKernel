# Backup verification and ARM64 packaging

## Windows recovery drill

Start the local development server once to create the admin account. Use PowerShell 7, Node.js and Git at the repository root. Pick a quiet window without running jobs or upcoming schedules.

```powershell
./scripts/dev.ps1
./scripts/pg-tools.ps1
node scripts/recovery.mjs verify
```

| Command | Effect |
| --- | --- |
| `node scripts/recovery.mjs backup` | Create a backup under `.data/backups`. |
| `node scripts/recovery.mjs verify` | Create a backup and test it in isolation. |
| `node scripts/recovery.mjs verify <id>` | Verify a specific backup again. |

If the password changed, supply the admin password at backup time through `FLOWKERNEL_RECOVERY_PASSWORD`. Linux Compose uses a [separate backup format](../infra/arm64/DEPLOY.md#backup-and-restart).

## What the drill verifies

1. Capture the PostgreSQL `flowkernel` schema, available build logs, step snapshots and successful artifacts. Active work or changed table fingerprints abort the backup. The comparison excludes worker `last_seen` and live Go process samples. Worker drain flags are preserved.
2. Check file checksums against the manifest and artifact sizes and hashes against the database. Checksums detect corruption. Restore only trusted backups.
3. Restore into a randomly named database and temporary file tree. Compare row counts and contents for 17 tables in the current schema, including both notification tables. Older schemas include fewer tables. Leave the original database untouched.
4. Start a separate loopback server with worker dispatch, scheduling and automatic cleanup disabled. Verify authentication, history, accounts, managed source count and the latest available successful download. Test ID allocation and clean up the temporary database and files.

The backup preserves retention policies and expiry markers. Expired files are omitted from new local backups. Older backups remain unchanged. Review restored policies before starting a regular server.

## Keys and sources

Store `.data/master-key` or the injected `FLOWKERNEL_MASTER_KEY` separately. The database contains ciphertext and nonces for project secrets and Git credentials. Restore the original key and project configuration. The drill compares encrypted data. To verify decryption, run a trusted workflow that requests a restored secret.

The `managed_source` table includes origins, state and encrypted credentials. Preserve the allowed hosts, CA bundle and file-based source configuration separately. Verification counts registrations without contacting remotes. Test connections in the admin console before resuming operations. Revoke replaced tokens at the provider because old backups may retain them.

Backups contain logs and password hashes. Restrict access, set a retention period and exclude them from Git and distribution archives.

## Package Linux ARM64

From a clean `main` checkout run `./scripts/package-arm64.ps1`. Tests and builds precede packaging. The archive and checksum appear under `.tools/releases` unless you supply `-OutDir`. The app image clones the bundled Git history to pin local main. The JVM and two workers communicate over loopback gRPC and share a persistent build directory. Follow the [ARM64 guide](../infra/arm64/DEPLOY.md) for installation and recovery.

## Check a Linux ARM64 backup

Follow the [isolated restore procedure](../infra/arm64/DEPLOY.md#verify-a-backup) in the extracted package. Use a completed backup from `sh backup.sh`. The Windows recovery command above uses a different backup layout.

In the OCI Ampere A1 drill, the verifier restored a v0.17.0 dump with two completed builds and matched both archived ARM64 binaries to their database records. The original database stayed online. This exercise covered the dump and retained artifacts on one host. See the [two-runner exercise](#arm64-migration) for a separate test with a private Git fixture.

## Deployment state

Backups include deployment records. Target configuration, installed files and rollback copies live outside the build store. Back them up together while no deployment is active. Verification disables deployment targets. Restore the original absolute paths, endpoint settings and matching files before restarting the regular controller. Startup rolls interrupted deployments back only when the stored target fingerprint matches. Keep targets offline if a rollback needs repair.

## GitHub deliveries

The database includes delivery IDs, payload hashes and reporting progress. Store the private hook configuration separately. The verification server disables hooks. Restoring the live controller may resume pending checkouts and status posts. Stop the original instance first and check that the restored repository mapping and credentials are current.

## Build notifications

Keep the private file referenced by `FLOWKERNEL_NOTIFICATIONS` in separate storage. A backup includes queued deliveries and destination identifiers. Before restarting a live controller, [inspect the queue](notifications.md) and check which notifications have already reached their recipients since the backup. Restoring an earlier queue can repeat deliveries. Keep the original controller stopped during cutover.

## CI recovery exercise

The Docker builds workflow sets `FLOWKERNEL_TEST_RECOVERY=1` for the source integration suite. After the workers and controller stop, the suite invokes `node scripts/recovery.mjs verify` against the temporary PostgreSQL database and build directory. The service container supplies matching dump and restore tools. The drill checks row fingerprints, retained artifact bytes, unauthenticated denial, authenticated downloads and the next generated ID. A missing artifact fails the CI exercise. Only synthetic fixture credentials are used. The restored controller starts without notification destinations, GitHub hooks or remote workers. This is a single-host restore and does not cover migration between ARM machines.

## ARM64 migration

For an operator-led migration, follow [the cutover checks](../infra/arm64/DEPLOY.md#verify-a-planned-cutover). The [portable verifier](../infra/arm64/check-cutover.py) captures recent retained outputs on the source, checks private Git and downloads after restore, and verifies a new named-worker run at the captured commit. The two-runner workflow exercises these commands before and after a controller restart. A successful rehearsal on GitHub does not measure downtime on OCI.

Run **Actions → ARM64 migration → Run workflow** on a trusted revision. The [workflow](../.github/workflows/migration.yml) uses two ephemeral Ubuntu ARM64 runners and the quick-start Compose stack. Each builds its own image from the same commit.

1. The source checks a private HTTPS Git fixture and builds the bundled Go worker. The [deployment rehearsal](internal-pilot.md#automated-deployment-rehearsal) adds three builds, a healthy release and a completed rollback. Its requester submits the candidate again and leaves that request pending.
2. The source runs `sh backup.sh --keep-stopped`. Only PostgreSQL may remain running. The verifier checks the database dump and all retained artifacts in isolation. The drill also copies the installed worker from the stopped project's file target. This extra file is outside the standard backup.
3. The second runner checks the Actions transfer against a separate source-job digest before extraction. It checks both backup files, requires an empty application schema, builds directory and target path, then restores into new volumes. The transfer contains synthetic data, checksums, two receipts and the installed worker. The destination generates fresh mTLS credentials.
4. The destination verifies authenticated Git access and the original download, runs a new build on the mTLS worker, drains it and queues another build pinned to it. It verifies the three pilot downloads, installed bytes, deployment history and pending approval against the source receipt.
5. An admin approves the original request. The [fault injector](../scripts/migration-pilot.py) waits for the probe to read the candidate from disk, holds the response and sends SIGKILL to the controller. The database must still say `DEPLOYING`. Killing the controller before publication or after a completed rollback fails the exercise.
6. The same mTLS worker process must reconnect with its drain flag intact. The verifier checks both earlier bundled downloads, Git access and the queued ID before resuming the worker. That ID must finish on the same worker. The bundled project and pilot must each retain exactly three runs.
7. A replacement controller starts while the health probe is unavailable. It must restore the previous bytes and report `ROLLBACK_FAILED` because it cannot confirm health. New deployments to the same target must return HTTP 409. After the probe returns, an admin retries rollback on the original deployment. The probe must observe the baseline, history must report `ROLLED_BACK` and a duplicate retry must return 409.

The source and destination run **sequentially on separate hosts**. The destination worker and replacement controller share the second host's Docker network. This checks host migration and process recovery. A sustained live connection between machines still requires the [separate-host transfer drill](transfer-drill.md).

### Read the recovery timings

The restore job summary reports whole seconds. The source-to-destination interval begins just before the backup command and includes runner scheduling, source verification, transfer and the destination image build. The destination-only timer starts with the outer archive check after PostgreSQL is ready. Its first checkpoint follows file extraction and database restore. The second includes controller startup, Git verification, a completed mTLS build and queueing the restart probe. Two restart timers begin just before SIGKILL. The first ends after the queued build and its artifact checks. The second includes verification of the restored file and the retry after probe recovery.

These intervals measure a synthetic drill. Set recovery targets separately for the deployment. The drill interrupts a queued build, so it does not establish exactly-once behavior for a running job or measure data loss during a production incident.

### Observed recovery times

#### Interrupted deployment and queued build

[Run 51320440593](https://github.com/mytrashcan/FlowKernel/actions/runs/51320440593) at [a9bb35e](https://github.com/mytrashcan/FlowKernel/commit/a9bb35e) used two fresh Ubuntu 24.04 ARM64 runners. Both controller containers had 1.6 CPUs and 5 GiB of memory. The destination mTLS worker had one CPU and 2 GiB. Repeat the current drill on a trusted branch with both worker releases in its history.

```sh
gh workflow run migration.yml --ref "$(git branch --show-current)"
gh run list --workflow migration.yml --event workflow_dispatch --limit 1
```

| Checkpoint | Seconds |
| --- | ---: |
| Cutover request through destination Git, download and build checks, including CI overhead | 115 |
| Destination archive checks, extraction, database and file restore | 2 |
| Destination restore start through new mTLS build and queue check | 28 |
| Controller kill through queued build completion | 12 |
| Controller kill through both queued build and verified rollback | 14 |

The 115 seconds include the 28 seconds, which include the 2 seconds. The later crash recovery took 14 seconds including the first 12 seconds. The source retained four builds. The destination completed build 5 and resumed queued build 6 under its original ID. Deployment 3 returned to deployment 1's exact bytes after a failed health confirmation and an explicit retry. The additional downloads and fault injection make this a different workload from the earlier baseline.

#### Earlier migration baseline

[Run 51030140182](https://github.com/mytrashcan/FlowKernel/actions/runs/51030140182) used two fresh Ubuntu 24.04 ARM64 runners at [ef23fd4](https://github.com/mytrashcan/FlowKernel/commit/ef23fd42a6065356d8e3cada67f728d89085cfdd). Both controllers used the quick-start limits of 1.6 CPUs and 5 GiB of memory. The destination worker had one CPU and 2 GiB of memory.

| Interval | Seconds |
| --- | ---: |
| Source cutover request through destination verification | 109 |
| Destination archive verification, extraction and database restore | 1 |
| Destination restore start through the first remote build and queue check | 25 |
| Controller SIGKILL through completion of the queued job | 10 |

The first three intervals overlap. This single run restored one original build. The original, the first destination build and the queued build each yielded an 18,129,829-byte Linux ARM64 worker with the same SHA-256. The authenticated Git check used a separate synthetic repository. The worker compiled the bundled Go project. Treat the values as observations for this fixture only.

### Test data and deployment boundaries

The fixture recreates the same Git content behind a fresh test CA on each runner. Only the controller and the fixture share the loopback interface. The test key and login are reproducible from the workflow run ID, and the disposable Git token is public. Treat the one-day workflow artifact as public test data. Never supply real projects, secrets or backups to this exercise.

For an actual migration, follow the [empty-host procedure](../infra/arm64/DEPLOY.md#restore-to-an-empty-host). Verify the original master key, private CA, project configuration, external deployment files and monitoring separately. The hosted drill cannot measure OCI downtime or verify an operator's key escrow.
