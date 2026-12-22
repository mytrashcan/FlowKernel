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

Run **Actions → ARM64 migration → Run workflow** on a trusted revision. The [workflow](../.github/workflows/migration.yml) uses two ephemeral Ubuntu ARM64 runners and the quick-start Compose stack. Each builds its own image from the same commit.

1. The source registers a private HTTPS Git fixture, checks its revision, runs the bundled Go build and downloads the result. It records the run ID, revision, size and SHA-256 before requesting a cutover backup with `sh backup.sh --keep-stopped`. Only PostgreSQL may remain running. The source verifies the dump and retained file in an isolated database before transfer.
2. The workflow transfers only the synthetic database dump, builds archive, checksums and test receipt. The destination compares the transfer against a separate digest from the source job, checks both backup files and requires an empty schema and build directory.
3. The destination restores into fresh volumes with new database credentials. It signs in with the original test account, downloads the original artifact, compares its length and digest, checks the private Git revision using the restored credential and completes another build with a higher run ID on a separately enrolled mTLS worker container. The new worker credentials are generated on the destination and excluded from the backup.
4. The destination drains the remote worker and queues a build pinned to it. The drill sends SIGKILL to the controller, replaces its container and reuses the database and build volumes. The same remote worker process must reconnect. The verifier checks both downloads, authenticated Git access, the drain flag and the queued ID before resuming the worker. That original ID must succeed on the same worker. The build list must contain exactly the three expected IDs.

### Read the recovery timings

The restore job summary reports whole seconds. The source-to-destination interval begins just before the backup command and includes runner scheduling, source verification, transfer and the destination image build. The destination-only timer starts with the outer archive check after PostgreSQL is ready. Its first checkpoint follows file extraction and database restore. The second includes controller startup, Git verification, a completed mTLS build and queueing the restart probe. The restart timer begins just before SIGKILL and ends after the recovered build and its artifact checks.

These intervals measure a synthetic drill. Set recovery targets separately for the deployment. The drill interrupts a queued build, so it does not establish exactly-once behavior for a running job or measure data loss during a production incident.

### Observed recovery times

[Run 51030140182](https://github.com/mytrashcan/FlowKernel/actions/runs/51030140182) used two fresh Ubuntu 24.04 ARM64 runners at [ef23fd4](https://github.com/mytrashcan/FlowKernel/commit/ef23fd42a6065356d8e3cada67f728d89085cfdd). Both controllers used the quick-start limits of 1.6 CPUs and 5 GiB of memory. The destination worker had one CPU and 2 GiB of memory. To repeat the exercise, dispatch the ARM64 migration workflow on a trusted branch containing the drill.

```sh
gh workflow run migration.yml --ref "$(git branch --show-current)"
gh run list --workflow migration.yml --event workflow_dispatch --limit 1
```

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
