# FlowKernel 0.34.0 · Linux ARM64

The target is an OCI Ampere A1 with 2 OCPUs and 12 GB RAM. Install Docker Engine, Compose v2 (2.39 or later recommended), OpenSSL, curl, GNU coreutils and tar on Linux ARM64. The first build downloads Docker Hub images and Go modules. The archive contains the controller, web console, ARM64 worker, a Git bundle of main for self-builds and monitoring configuration. `REVISION` identifies the bundled commit. The built-in Go workflow ran on an OCI Ampere A1 with Ubuntu 24.04, Docker Engine 29.1.3 and Compose 2.40.3. Backup verification also needs Python 3.10 or later.

On upgrade, sign in as an admin and assign project access under **Administration → Project permissions**, including for the built-in source. Give each project a permanent ID.

The default package runs only local workers. The app container keeps the gRPC listener private. To accept trusted workers over SSH, enable the [optional overlay](#remote-worker-overlay).

## First start

Place the archive and checksum together. Start on a host without an existing Compose project named `flowkernel`.

```sh
sha256sum -c FlowKernel-0.34.0-linux-arm64.tar.gz.sha256
tar -xzf FlowKernel-0.34.0-linux-arm64.tar.gz
cd flowkernel-0.34.0
sh start.sh
```

The first launch generates random credentials under `.env` and `private/`. The console and Grafana both start with username `admin`. Read `CONSOLE_PASSWORD` and `GRAFANA_PASSWORD` from `.env` in a trusted terminal. Keep these files private and out of Git. The application database role has no superuser privileges.

Published ports bind to host loopback. Leave OCI application ports closed. On your workstation replace `user@host` with the SSH destination.

```sh
ssh -N -L 18787:127.0.0.1:8787 -L 13000:127.0.0.1:3000 user@host
```

Check both workers and run the built-in Go build in the [console](http://127.0.0.1:18787). Check collection in [Grafana](http://127.0.0.1:13000/d/flowkernel-ops). For diagnostics use `docker compose ps` and `docker compose logs --tail 80 app db`. For other toolchains configure a [dedicated build engine](#docker-build-engine). Run only trusted code.

## Remote worker overlay

Run the normal first start. Create `private/workers.json` from the [remote worker guide](https://github.com/mytrashcan/FlowKernel/blob/main/docs/remote-workers.md) using distinct token digests and approved project IDs. Give the application UID 10001 read access to this file. Keep the original worker tokens only on the workers.

```sh
chmod 0444 private/workers.json
docker compose -f compose.yaml -f compose.workers.yaml config --quiet
docker compose -f compose.yaml -f compose.workers.yaml up -d --no-deps --wait app
docker compose -f compose.yaml -f compose.workers.yaml port app 9797
```

The private directory stays mode 0700. Expect `127.0.0.1:9797`. Set `WORKER_HOST_PORT` in `.env` to change the host port. Keep OCI ingress closed and forward this loopback port over SSH. The app listens on all container interfaces when the overlay is active. Restrict the Compose network to trusted containers. Empty worker registries prevent startup in this mode.

Keep using both Compose files when recreating the app. Include any existing override file explicitly. Running the base `sh start.sh` alone reverts to local-only mode. To disable the listener intentionally, drain remote work and recreate the app with the base Compose file alone.

## Master key

On fresh installs `init.sh` writes `MASTER_KEY` to `.env`. Use the following command on an older installation only if the entry is missing and no data depends on an earlier key. For restores, recover the original key from separate storage.

```sh
if ! grep -q '^MASTER_KEY=' .env; then
    umask 077
    openssl rand -hex 32 | sed 's/^/MASTER_KEY=/' >> .env
fi
```

Recreate the app to load environment changes. Without a key, saving or decrypting project secrets and private Git credentials fails. Builds without encrypted values can still run.

## Retention

Select a project under **Administration → Project permissions** and preview **File retention**. Automatic cleanup defaults to off. When enabled, the first scan starts after one minute and later scans run hourly, handling up to 100 runs per project per pass. Restored policies take effect on startup. Manage backups and Git caches separately.

## Backup and restart

Pause producers and drain work before running `sh backup.sh`. A routine backup stops the app and attempts to restart it on exit, including after a dump failure. Confirm the app is healthy before resuming work.

For a planned cutover, run `sh backup.sh --keep-stopped`. Once the app stops, this mode leaves it stopped even on failure. Check `docker compose ps` and the command exit status. Never proceed with a failed backup or with the source controller still running. If abandoning the cutover, first stop the destination and reconcile any writes made there. Only then run `docker compose start app` on the original host and verify service health.

Each `backups/<UTC timestamp>/` directory contains a database dump, build directory archive and checksums. A `.tmp` suffix means incomplete. Backups include password hashes, logs and cached source. Restrict access, encrypt copies and store them separately. Prometheus history and manual Grafana changes are excluded.

Use `docker compose down` to stop and `sh start.sh` to restart. Adding `-v` removes persistent volumes. Before upgrading, back up data, securely transfer `.env`, `private/` and custom configuration, and retain the Compose project name and volumes. Editing `.env` cannot change an initialized database password.

## Verify a backup

From the extracted package, run the following with Docker access. Choose a completed, trusted backup. Keep enough free disk for a temporary copy of the database.

```sh
python3 verify-backup.py /absolute/path/to/backups/YYYYMMDDTHHMMSSZ
```

The command checks both archive digests, restores the dump into a disposable PostgreSQL container with networking disabled and checks the size and SHA-256 of each retained artifact. It prints run, build and verified artifact counts. A nonzero exit means verification failed. Keep the original data and investigate before restoring. The verifier removes its temporary container and volume on exit.

This check can run while the application is online. It does not start a second controller, validate credentials or restore deployment targets. Checksums cannot authenticate an untrusted backup.

## Verify a planned cutover

Use the same version of `check-cutover.py` on both hosts. It contacts the loopback console and prompts for the administrator password. Put `--port 8787` or `--user admin` before the action to override a default. Do not put credentials on the command line.

1. Freeze branch updates, pause triggers and drain work. Choose a build project with retained output and an enabled private Git project with stored credentials. They may be the same project. Record UTC time and the installed revision. Capture before stopping the source. Replace the example IDs with your registered IDs.

```sh
python3 check-cutover.py capture /secure/cutover.json --source reports --private internal
```

2. Keep the receipt private and transfer it alongside the trusted backup through an authenticated channel. Use the planned cutover backup mode above. Confirm the original controller stays stopped. Follow the empty-host restore below. Before admitting normal traffic, run the check on the destination.

```sh
python3 check-cutover.py check /secure/cutover.json
```

3. In Builds, select the captured project and commit, choose a named worker and run a new build. Use its actual ID and worker name below. Record the time when the proof succeeds and any operator intervention.

```sh
python3 check-cutover.py prove /secure/cutover.json --worker edge --run 123
```

All three commands check private Git and stream the selected downloads through SHA-256. The receipt stores project IDs, revisions, registration generation, run IDs, lengths and hashes. Capture covers retained downloads in the latest 50 project builds. Use `verify-backup.py` for full archive coverage. Proof requires a successful new run at the captured project head with matching target and actual worker. It verifies that run's download against its own recorded digest. The tool never submits a build. A failure leaves the decision to reopen traffic with the operator. Reconcile destination writes before returning to the original host.

## Restore to an empty host

Use a trusted backup and the same package version. Stop the original instance to prevent duplicate scheduled work. Extract the archive on a clean host with no existing volumes. Enter `flowkernel-0.34.0` and replace the backup path below.

**Before starting the restored application**, ensure its configuration includes the original master key, Git hosts, trusted CA and any source configuration. On a fresh host run `sh init.sh` first, then securely replace the generated `MASTER_KEY` with the original. Keep the new host’s database credentials consistent with its new database. Review saved retention settings before allowing automatic cleanup.

```sh
set -eu
backup=/absolute/path/to/backup
(cd "$backup" && sha256sum -c SHA256SUMS)
sha256sum -c SHA256SUMS
test -s .env && test -s private/metrics-token || exit 1
docker compose build app
docker compose up -d --wait db
test "$(docker compose exec -T db psql -U flowkernel -d flowkernel -Atc "SELECT count(*) FROM pg_namespace WHERE nspname='flowkernel'")" = 0
docker compose run --rm --no-deps -T --entrypoint sh app -ec 'cd /var/lib/flowkernel && test -z "$(ls -A builds)" && tar -xzf -' < "$backup/builds.tar.gz"
docker compose exec -T db pg_restore --single-transaction --exit-on-error --no-owner --no-acl -U flowkernel -d flowkernel < "$backup/database.dump"
sh start.sh
```

Sign in with the account credentials from the backup. Check admin access, recent history, source connectivity and artifact SHA-256 values. Grafana starts fresh.

## Connect repositories

For console registration, prepare the Docker engine and images first. The default host is `github.com`. To include internal Git, set `GIT_HOSTS=github.com,git.example.org:8443` in `.env` using exact hostnames and explicit ports. Recreate the app. For a private CA, mount its PEM bundle read-only in `compose.override.yaml` and set `FLOWKERNEL_GIT_CA_FILE` to its container path. Enter a read-only token through **Administration → Repository management** over the SSH tunnel. Keep tokens out of URLs.

For file registration, create `sources.json` and `compose.override.yaml` alongside the original `compose.yaml`. Preserve the packaged file for checksum verification. This example fetches the public FlowKernel main branch. Review the displayed commit before running.

```json
[{"id":"upstream","origin":"https://github.com/mytrashcan/FlowKernel.git","branch":"main","module":"worker"}]
```

```yaml
services:
  app:
    environment:
      FLOWKERNEL_SOURCES: /etc/flowkernel/sources.json
    volumes:
      - ./sources.json:/etc/flowkernel/sources.json:ro
```

Grant UID 10001 read access to the file. Run `sh start.sh` to apply the override. For changes to source entries alone, run `docker compose restart app`. Without an image, compatible Go projects run inside the app container using preloaded modules. Assign project grants separately. Back up both configuration files outside the build volume.

## Docker build engine

The app includes the Docker CLI. The default Compose installation grants no build daemon access. For Docker workflows, prepare a dedicated Linux engine with mutual TLS. Merge these settings into the existing app override and replace the hostname. If all projects use console registration, omit `FLOWKERNEL_SOURCES` and the `sources.json` mount.

```yaml
services:
  app:
    environment:
      FLOWKERNEL_SOURCES: /etc/flowkernel/sources.json
      DOCKER_HOST: tcp://build-engine.internal:2376
      DOCKER_TLS_VERIFY: "1"
      DOCKER_CERT_PATH: /run/build-client
    volumes:
      - ./sources.json:/etc/flowkernel/sources.json:ro
      - ./private/build-client:/run/build-client:ro
```

Place `ca.pem`, `cert.pem` and `key.pem` in `private/build-client` and restrict read access to UID 10001. Docker access grants control of the daemon. Keep the app host’s Docker socket private and disable plaintext daemon access.

For a file-based Java project, use this `sources.json` entry.

```json
[{"id":"java-demo","origin":"https://github.com/mytrashcan/FlowKernel.git","branch":"main","module":"examples/ci/java","image":"eclipse-temurin:21-jdk-jammy"}]
```

Run `docker pull eclipse-temurin:21-jdk-jammy` on the build engine first. Provide `/bin/sh`, `tar`, `timeout`, `cat`, `mkdir`, the toolchain and all offline dependencies in the image. Version 2 also needs `sleep`. The registered image must match `.flowkernel.yml` exactly. A missing engine or image fails the build without host fallback.

## Local file deployments

For approved deployment, mount the target JSON read-only and each dedicated destination directory read-write in the app override. Set FLOWKERNEL_DEPLOY_TARGETS to the in-container JSON path. Use absolute container paths writable by UID 10001. Health URLs resolve from the app container. Back up the destination directories separately and preserve the configuration on upgrades.

## GitHub events

Mount a private hooks JSON file read-only in the app override, readable by UID 10001. Set FLOWKERNEL_GITHUB_HOOKS to its container path. Forward only the configured POST webhook routes via HTTPS. Keep the UI on loopback. The controller needs outbound access to Git and the status API. Store a backup of hook settings separately from the database.

## Build notifications

Mount the [route file](https://github.com/mytrashcan/FlowKernel/blob/main/docs/notifications.md) read-only on the app, readable by UID 10001. Set FLOWKERNEL_NOTIFICATIONS to the in-container path. Keep it outside the build volume. Configure outbound access only for the selected providers.

## Build timeouts

Add `FLOWKERNEL_BUILD_TIMEOUTS=flowkernel=420,web=240` to the Compose `.env` file. Use registered project IDs and integer seconds from 30 to 1800. Duplicate IDs or invalid entries stop controller startup. Unlisted projects use 180 seconds. The same variable works with Quick Start Compose.

Drain active builds before recreating the app with your usual Compose files. Check the limit in **Builds**. Update remote worker binaries too. Older Docker workers retain their internal 175-second timer. To revert, remove the setting and recreate the app. See [worker preparation](../../docs/build-cache.md#prepare-a-worker) before increasing limits.
