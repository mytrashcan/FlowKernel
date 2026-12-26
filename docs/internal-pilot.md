# Internal pilot runbook

Use an isolated ARM64 installation, one trusted repository and a disposable file target. Keep the console on loopback. Assign one operator to run the procedure and a second to repeat it from these instructions. Use separate accounts for the deployment requester and approver.

## Automated deployment rehearsal

Run **ARM64 deployment pilot** from GitHub Actions on a trusted branch containing both release commits. The [workflow](../.github/workflows/pilot.yml) checks out full history without persisted credentials. It builds the quick-start image from the selected commit and starts PostgreSQL and the controller on one fresh GitHub-hosted Ubuntu 24.04 ARM64 runner. The controller container has a 1.6 CPU and 5 GiB memory limit. The two local workers share this limit.

1. The [driver](../scripts/pilot.py) creates a project branch inside the container's copy of the repository. It builds the Go worker from v0.29.0 twice and v0.31.0 once, sequentially. It checks the revision, AArch64 ELF header, byte count and SHA-256 of each download. Both baseline downloads must match and the candidate must differ.
2. An account without project access must see an empty build list and receive HTTP 404 for the artifact. The requester must receive 403 for a production approval. An admin supplying the wrong digest must receive 409 before approving the reviewed digest.
3. A [loopback probe](../scripts/pilot-health.py) hashes the installed file through a read-only mount. It accepts the baseline, deliberately returns 503 for the candidate, then must see the baseline again. This simulates a failed health check. It does not indicate a defect in v0.31.0.
4. The driver checks the restored file independently, links the rollback to the original deployment and verifies the audit event. The job summary includes run IDs, revisions, queue and execution times, sizes, hashes and deployment IDs.

Queue time runs from database availability (`available_at`) to the worker claim (`started_at`). Execution time uses the reported `elapsed_ms`. The application image already includes a warmed Go cache, so these samples cannot estimate cold builds or sustained throughput.

The production label selects the approval policy for a disposable file. The rehearsal never launches the deployed binary. It exercises separate accounts under one script. The [two-host recovery drill](recovery.md#arm64-migration) also transfers a pending approval and interrupts publication. Independent operators, service readiness, live cross-host connectivity and recovery on the target infrastructure remain part of the manual pilot below.

### Sample result

[Actions run 51319498776](https://github.com/mytrashcan/FlowKernel/actions/runs/51319498776) used controller revision `a99a72a`. The job summary records the full digests.

| Run | Worker revision | Queue (ms) | Execution (ms) | Bytes | SHA-256 prefix |
| --- | --- | ---: | ---: | ---: | --- |
| 1 | v0.29.0 | 471 | 2,408 | 18,127,514 | `e75bf57ff2b7` |
| 2 | v0.29.0 | 80 | 2,147 | 18,127,514 | `e75bf57ff2b7` |
| 3 | v0.31.0 | 78 | 2,263 | 18,129,829 | `d986a6c43512` |

Deployment 1 installed run 1. Deployment 2 installed run 3, triggered the deliberate HTTP 503 and finished as `ROLLED_BACK`. The probe returned HTTP 200 again and the installed file matched run 1's full SHA-256.

## Establish a baseline

1. Follow the [ARM64 installation guide](../infra/arm64/DEPLOY.md). Record the package version, bundled revision, Compose project name, worker platform and Docker image ID. Check `docker compose ps`, `df -h` and `docker system df`. Reserve space for a backup, an extracted copy and another database.
2. Give the operator access to the test project. Verify that an account without access cannot read its history or download its artifacts. Keep permanent project IDs. Restrict changes to workflow files and registered branches.
3. Run a trusted commit twice with the approved image available offline. Record queue time, duration, run IDs and downloaded SHA-256 values. Check the revision and file bytes against the expected output for each run. Use `sha256sum FILE` on Linux.
4. Agree on the maximum acceptable outage and data loss before the recovery exercise. Record the last completed run that must survive.

The target host has 2 OCPUs and 12 GB of memory. Start with a single Docker build. Each job has one CPU, 1.5 GiB of RAM, 128 processes, a 1 GiB temporary workspace and a default project timeout of 180 seconds. Record the configured timeout for the selected project. Keep snapshots within 32 MiB and the single artifact within 64 MiB. These limits do not predict throughput. Only admit trusted code to the pilot.

## Rehearse a failed release

Use the environment named `production` on the isolated pilot installation to enforce separate approval. Use a health endpoint that returns success for a known good file A and fails for a distinct test file B. Confirm that the endpoint reads the file from the test destination. Never point it at a shared service.

1. Configure a [local file target](../README.md#deploy-an-artifact). Have the operator request A and the admin compare its commit and digest before approving. Verify the installed hash and health response.
2. Publish B through the same approval path. Wait for the failed health check and automatic rollback. Verify A's bytes and healthy response again. Record both deployment IDs and the result in **Deployment history**.
3. If recovery fails, stop further requests. Preserve the target, rollback copy and deployment records. Repair the endpoint or recover A using the verified copy, then retry rollback. A healthy endpoint with unexpected bytes fails the exercise.

## Capture and replay the pilot evidence

Use Python 3.11 or later and the same [cutover tool](../infra/arm64/check-cutover.py) on both hosts. The tool reads the local console and hashes a regular file accessible to the operator. For a container deployment, take a fresh copy from the **active mount** immediately before each command. Never reuse an earlier copy for the destination check.

Use the first successful build of A for deployment. The repeat build of A must have a higher ID and identical bytes. Build B after the repeat, with a different commit and digest. Confirm that the rollback identifies the successful deployment of A as its predecessor. Keep all three runs and both deployments within the latest 50 entries for the project. Freeze other publications and keep the pilot Git branch available.

After rollback, capture evidence before taking the backup. Replace the example identifiers with values from Builds and Deployment history. The four arguments to `--pilot` are the project, **successful deployment ID**, **repeat build ID** and **rolled-back deployment ID**, in that order. The build project used for the named-worker proof and the authenticated Git project can differ from the deployment project.

```sh
python3 check-cutover.py capture /secure/pilot.json --source reports --private internal \
  --pilot reports 7 101 8 --installed /srv/pilot/release
```

After restoring the database, retained artifacts and deployment directory, check the evidence on the destination before starting new work. Use the current destination file in both commands. The second command requires a new named-worker build at the captured head. Run it through Builds first and replace 103 with the resulting run ID.

```sh
python3 check-cutover.py check /secure/pilot.json --installed /srv/pilot/release
python3 check-cutover.py prove /secure/pilot.json --installed /srv/pilot/release \
  --worker edge --run 103
```

The tool checks the recorded decision outcomes and account separation, downloads and hashes all three builds, and compares the installed file with A. It rejects an intervening successful production release. Keep the receipt private. It includes project identifiers and commit and artifact digests. Pilot receipts use version 2 so an older verifier rejects them. Existing version 1 receipts cover the original cutover checks only.

The commands neither submit a build nor contact the service health endpoint. Inspect the live health response separately. Use a fresh installation and a new receipt per operator. Two different account names alone cannot establish that two people completed the procedure independently.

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
