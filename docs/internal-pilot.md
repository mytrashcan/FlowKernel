# Internal pilot runbook

Use an isolated ARM64 installation, one trusted repository and a disposable file target. Keep the console on loopback. Assign one operator to run the procedure and a second to repeat it from these instructions. Use separate accounts for the deployment requester and approver.

## Establish a baseline

1. Follow the [ARM64 installation guide](../infra/arm64/DEPLOY.md). Record the package version, bundled revision, Compose project name, worker platform and Docker image ID. Check `docker compose ps`, `df -h` and `docker system df`. Reserve space for a backup, an extracted copy and another database.
2. Give the operator access to the test project. Verify that an account without access cannot read its history or download its artifacts. Keep permanent project IDs. Restrict changes to workflow files and registered branches.
3. Run a trusted commit twice with the approved image available offline. Record queue time, duration, run IDs and downloaded SHA-256 values. Check the revision and file bytes against the expected output for each run. Use `sha256sum FILE` on Linux.
4. Agree on the maximum acceptable outage and data loss before the recovery exercise. Record the last completed run that must survive.

The target host has 2 OCPUs and 12 GB of memory. Start with a single Docker build. Each job has one CPU, 1.5 GiB of RAM, 128 processes, a 1 GiB temporary workspace and 180 seconds. Keep snapshots within 32 MiB and the single artifact within 64 MiB. These limits do not predict throughput. Only admit trusted code to the pilot.

## Rehearse a failed release

Use a health endpoint that returns success for a known good file A and fails for a distinct test file B. Confirm that the endpoint reads the file from the test destination. Never point it at a shared service.

1. Configure a [local file target](../README.md#deploy-an-artifact). Have the operator request A and the admin compare its commit and digest before approving. Verify the installed hash and health response.
2. Publish B through the same approval path. Wait for the failed health check and automatic rollback. Verify A's bytes and healthy response again. Record both deployment IDs and the result in **Deployment history**.
3. If recovery fails, stop further requests. Preserve the target, rollback copy and deployment records. Repair the endpoint or recover A using the verified copy, then retry rollback. A healthy endpoint with unexpected bytes fails the exercise.

## Upgrade and recover

1. Pause producers, including schedules and inbound hooks. Drain queued and active jobs, deployments and uploads. Check the [notification queue](notifications.md). Preserve the current package, configuration, master key, trusted CA and deployment directories separately.
2. For cutover, run `sh backup.sh --keep-stopped` from a package supporting the flag. On older packages run `sh backup.sh` and stop the app again after its automatic restart. Confirm the original controller is stopped. Keep producers paused. [Verify the backup](../infra/arm64/DEPLOY.md#verify-a-backup) and record its timestamp and digests. Stop if verification fails.
3. On an isolated empty host, follow the [restore procedure](../infra/arm64/DEPLOY.md#restore-to-an-empty-host) with the old version. Keep outbound delivery disabled and the original controller stopped during cutover. Keep remote workers disconnected until you verify the recovered queue. Verify login, project grants, private Git access and the last retained download.
4. Rehearse the upgrade on this restored copy first. Stop the old stack with `docker compose down` and preserve its volumes. Check the new package checksums. Transfer the configuration, preserving the project name, database credentials and master key. Review overrides and run `sh start.sh`. Repeat the baseline and verify the old download again.
5. If migration or verification fails, stop the candidate. Preserve its logs and data. Restore the pre-upgrade backup into empty volumes with the original package. Avoid starting old binaries against a migrated database. Reconcile any writes after the backup before allowing traffic.
6. Resume producers on only one controller. Confirm a new build completes. Record elapsed time from the pause to the successful build, and compare the latest recovered run with the agreed recovery point.

## Incident checks

| Symptom | First checks | Resume when |
| --- | --- | --- |
| Queue stops moving | Inspect platform, project grants, heartbeat and tunnel. Check whether a replacement already exists before resubmitting. | An eligible worker claims a test run and it completes once. |
| Missing or mismatched download | Check expiry, run ID, disk space and recorded digest. Suspend promotion and preserve the suspect bytes. | A trusted build or restored file matches its expected digest. |
| Private checkout fails | Verify the original master key, allowlisted host and port, CA and repository access. Keep tokens out of logs. | The connection check returns the expected revision. |
| Disk pressure | Pause new work and review retention previews. Protect current releases, rollback files and backups. | A test build and verified backup both fit. |

## Record the result

Keep one row per operator in a private incident log. Omit credentials, cookies and private URLs.

| Operator | Version and host | Build and deployment IDs | Restored run and digest | Outage and data loss | Pass or blocker |
| --- | --- | --- | --- | --- | --- |
| | | | | | |

Require both operators to reproduce the release, rollback and restore within the agreed limits. Record any undocumented intervention and repeat the affected step. The [automated ARM64 drill](recovery.md#arm64-migration) covers synthetic data and cannot establish pilot readiness by itself.
