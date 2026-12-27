# Architecture decision records

[System diagram](../README.md#architecture) · [API reference](requirements.md) · [Recovery](recovery.md)

A single Spring Boot controller coordinates PostgreSQL and local Go workers over gRPC. The records below follow the system’s evolution. The original built-in jobs, console pipelines and repository workflows have different execution rules.

| Area | Decisions |
| --- | --- |
| Scheduling | [Jobs](#adr-001--built-in-jobs) · [Queue](#adr-002--postgresql-queue) · [Retries](#adr-003--schedules-and-retries) · [Leases](#adr-004--worker-leases) · [Pipelines](#adr-005--pipeline-attempts) |
| Builds | [Self-build](#adr-006--worker-self-build) · [Git](#adr-009--commit-pinning) · [Docker](#adr-010--container-builds) · [Parallel steps](#adr-011--parallel-steps) · [Output](#adr-012--logs-and-downloads) |
| Access | [Sessions](#adr-007--console-sessions) · [Grants](#adr-013--project-access) · [Secrets](#adr-014--project-secrets) · [HTTPS](#adr-016--managed-https-repositories) |
| Operations | [Metrics](#adr-008--operational-metrics) · [Retention](#adr-015--file-retention) |

## ADR 001 · Built-in jobs

The local server listens on loopback. `FLOWKERNEL_WORKER` selects the executable. Built-in jobs use names from the `job` table and run fixed operations without a shell. The worker buffers a single line and the controller rejects output over 4,096 bytes. Repository builds later added separate paths for streaming, process cleanup and resource limits.

## ADR 002 · PostgreSQL queue

Flyway manages job definitions in `job` and attempts in `job_run`. The API returns HTTP 202 after persisting a request. A single update claims a row using `FOR UPDATE SKIP LOCKED`, highest priority first and lowest ID first on ties. The transaction ends before the process runs. Workers originally polled every 500 ms. [Adaptive polling](benchmarks/README.md) now shortens the wait after a job.

Queue cancellation updates only `QUEUED` rows. Built-in jobs have a 1.5-second execution limit. Every two seconds the controller marks expired running leases `INTERRUPTED`. Their side effects are unknown, so automatic retries exclude them. A single controller manages two workers. Execution has no exactly-once guarantee.

**Verification.** Go tests and PostgreSQL integration tests cover selection, cancellation, competing claims, interruption and results. A local HTTP run submitted `slow`, `inventory` and `success`, then cancelled the last request. The respective outcomes were `TIMED_OUT`, `SUCCEEDED` and `CANCELLED`.

## ADR 003 · Schedules and retries

Every 500 ms the poller claims up to 50 due schedules. It inserts the run and advances the next occurrence in one transaction. A unique schedule ID and due-time pair prevents duplicates. After downtime the controller submits one missed occurrence and advances beyond the present. Resuming a paused schedule skips missed occurrences.

Only `FAILED` and `TIMED_OUT` attempts qualify for configured retries after 2, 4 and 8 seconds. One SQL statement records the outcome and creates the next attempt. A unique constraint on `retry_of` prevents duplicate successors. Sustained high-priority traffic can starve lower priorities.

The React console refreshes the latest 100 runs and schedules every 1.5 seconds. List summaries cover those 100 runs. The development script checks TypeScript and runs Vite. Maven packages the static files into the server JAR.

## ADR 004 · Worker leases

Each poll updates `worker_node` and checks for active work under that name. A partial unique index permits one `RUNNING` row per worker. A claim gets a UUID and an eight-second lease measured by PostgreSQL. Workers renew every second. The result transaction checks the worker name, run ID, token and expiry. Late reports cannot change a finished run.

The local supervisor checks `alpha` and `beta` every three seconds and restarts exited processes. A replacement waits for its predecessor’s lease to expire. Local workers exit after losing contact for over 15 seconds. Moving workers to separate hosts requires individual authentication and transport encryption because the current token is shared.

**Failure drill.** On Windows x64 with PostgreSQL 17.12 and two loopback workers, two timeout jobs occupied separate workers. After terminating alpha, beta completed an inventory job and alpha’s run became `INTERRUPTED`. With supervision enabled, terminating idle alpha yielded a new PID four seconds later. Two more timeout jobs ran on separate workers. The drill covered process failure only.

## ADR 005 · Pipeline attempts

The controller validates a built-in pipeline and persists every step in one transaction. Roots start as `QUEUED` and other steps as `WAITING`. Worker availability and priority determine actual start times.

Every 300 ms the controller locks up to 32 active pipelines in order of last inspection. It reads each step’s latest attempt and queues a step once every dependency succeeds. Atomic retry creation keeps descendants waiting through backoff. Exhaustion, cancellation or interruption skips only dependent steps. The pipeline finishes after independent paths settle. The controller can resume reconciliation from `RUNNING` rows after a restart.

**Verification.** On Windows x64 with two Go workers and PostgreSQL 17.12, the timeout steps in [retry.yaml](../examples/retry.yaml) overlapped. After the second `timeoutB` attempt, `publish` and `notify` were skipped and `separate` succeeded. The browser displayed all four successful steps of [parallel.yaml](../examples/parallel.yaml). A cycle returned HTTP 400.

## ADR 006 · Worker self-build

The controller saves the build and commit together. Ordinary jobs, cron and pipeline YAML cannot submit `worker-ci` directly. The worker receives the run ID and SHA over gRPC and extracts `worker/` with `git archive` into a temporary workspace, rejecting symlinks and traversal. It uses a prepared Go module cache, runs tests and builds a Linux ARM64 binary. It renews the lease during the configured build window (default 180 seconds).

Workers and controller share per-run directories under `.data/builds`. Logs are capped at 512 KiB and streamed over SSE. Success records the reported size and digest. Downloads recompute the digest. See ADR 015 for retention. Separate hosts would need shared storage. Go tests run as the host user and require trusted code.

**Reproducibility check.** Runs 23–25 built `dd45967` on Windows x64 with Go 1.27.5 and local PostgreSQL. All three produced 15,415,044 bytes with SHA-256 `070c6226740dc1a92cc3e76bdd93a260e17595c1e9731293c95a27c69d5175d0`. Run 25 streamed the same 559 bytes as the saved log. These three runs only measured cross-compilation. Later, two native workers built the bundled Go project on OCI Ampere A1 at revision `ae18ddb` and produced identical artifact digests.

## ADR 007 · Console sessions

PostgreSQL holds BCrypt password hashes. The browser keeps a session cookie and sends CSRF tokens for form login and writes. Each API request checks account status and the session’s authorization version. Roles are admin, operator and viewer. Webhooks use separate signature verification.

The audit trail records POST requests, artifact downloads and HTTP 403 responses with time, principal, method, path, target ID and status. It excludes bodies, query strings, cookies and authorization headers. The audit write follows request handling and can fail independently of the operation. The log has no tamper protection.

## ADR 008 · Operational metrics

Every five seconds a PostgreSQL `REPEATABLE READ` transaction samples the preceding hour. Buckets exclude the start and include the end. Completion time determines the bucket for success, failure, timeout or interruption. Retries count separately. Empty P95 values appear blank in the console and as NaN in Prometheus. Queue delay is `started_at - available_at`, excluding scheduled waits and retry backoff.

Partial indexes support queue and completion queries. Micrometer exposes the latest sample and timestamp. Prometheus checks scrape failures, stale samples, absent workers and excessive queue wait. Grafana queries local Prometheus. See the [benchmark](benchmarks/README.md) for workload limits.

## ADR 009 · Commit pinning

At startup the controller reads a JSON array from `FLOWKERNEL_SOURCES`. The Windows launcher defaults to `.data/sources.json` when present. Give each origin, branch and module its own permanent ID. ADR 013 defines grants and ADR 016 adds console registration.

The built-in `flowkernel` project reads `worker/` on local `main`. File entries accept absolute local paths or public HTTPS URLs. Build requests select an ID. The server shows the SHA from `git ls-remote`, fetches the branch at depth one on submission and compares the SHA again. Concurrent fetches for one ID return HTTP 429. Other IDs proceed independently. Git commands have a 30-second limit.

Network calls finish outside the database transaction. The server pins matching commits under separate refs in `builds/.git-cache/repo-<id>.git` and writes the run and source metadata in one statement. The worker receives the SHA and module path over gRPC, extracts that tree with `git archive` and builds in a temporary directory. Upgrade workers and server together. Logs and outputs are separate per run.

Cache cleanup is manual. Drain the queue before a Windows backup because it excludes the cache and file configuration. Compose build-volume backups include cached source and need restricted access. Review all executable code, including changes from contributors who can write to a connected repository.

## ADR 010 · Container builds

The approved image and `.flowkernel.yml` define the project toolchain. Go implements the worker. The console’s built-in job DAG uses a separate schema. The `module` field selects the working directory. The workflow image must exactly match the registered image, which travels with the build metadata through PostgreSQL and gRPC. Host Go compatibility mode requires both an empty image and an absent workflow file.

Each build gets one container. The worker validates the pinned files and streams a tar archive over stdin. The container receives neither a host workspace mount nor a Docker socket. It runs offline as UID 10001 with a read-only root and Linux capabilities dropped. Limits are one CPU, 1,536 MiB RAM, 128 processes and 1 GiB of temporary space. The engine must enforce these limits. Killing the CLI can leave a container running, so cancellation also requests removal by name. The internal command timeout follows the remaining assignment deadline.

A workflow is one YAML document up to 16 KiB. Version 1 requires 1–24 steps with `name` and `run`. Each runs in a fresh `/bin/sh -e` in the shared workspace. A nonzero exit stops execution. The wrapper routes logs to stderr and reserves stdout for the optional artifact. Each relative path component starts with a letter, digit or underscore and may also contain dots and hyphens. Omitting the artifact produces no download. The server validates the display name separately and stores up to 64 MiB in `artifact.bin`. The Go builder retains its original filename and ELF checks.

Prepare dependencies in trusted images without passwords, tokens or private keys. This single-host model assumes trusted repositories and images. It provides no isolation guarantee between hostile tenants.

## ADR 011 · Parallel steps

Version 2 adds unique step IDs up to 40 characters starting with a letter. The worker rejects missing, duplicate and cyclic dependencies before starting the container. The `needs` list determines readiness regardless of declaration order.

Built-in pipelines distribute jobs across workers. A repository workflow keeps one workspace and uses `docker exec` to run up to two steps concurrently in one container. Parallel steps should write to distinct paths. Each free slot can immediately take a ready step. Failed steps cause descendants to become `SKIPPED`. Independent branches continue. Only complete success publishes an artifact.

On state changes the worker replaces `steps.json` via a temporary file. Snapshots omit commands. The console refreshes active runs and reads once more at completion. If a worker exits before its final update, terminal builds display stale `RUNNING` steps as `INTERRUPTED` and `WAITING` steps as `SKIPPED`. Older backups can lack snapshots.

## ADR 012 · Logs and downloads

Each parallel step buffers a line before acquiring the write lock and adding its ID. Completion flushes a final unterminated line. The buffer is bounded by the 512 KiB log limit, so progress output without newlines can appear late.

SSE readers of one run share a status lookup for 250 ms within the controller process. The last disconnect discards the cached result. Each reader keeps its own file handle, byte offset and authorization checks. Reconnects resume at `Last-Event-ID`.

The controller copies the artifact into a temporary file through a 64 KiB buffer while computing SHA-256. Both size and digest must match before the response starts. Serving that snapshot protects the download against later changes to the original. Each download needs up to 64 MiB of temporary disk space until completion or disconnect.

## ADR 013 · Project access

The source ID defines the project boundary. Separate modules can have distinct grants. Use a new ID for a different origin, branch or module. Removing a file registration blocks regular users. Admins can revoke residual grants. Reusing an ID would inherit history and permissions.

Admins manage every project. Other users start without access, including to `flowkernel`. A project viewer can read its logs and artifacts. Submitting or cancelling requires operator privileges at both account and project level. Account demotion reduces operator grants to viewer. Promotion to admin clears individual grants. The original push webhook targets the built-in source. ADR 018 adds per-project events.

Login reads the account and grants in one `REPEATABLE READ` snapshot. Updates lock the account row and change grants and session version together. Existing sessions expire on the next request. SSE checks the version roughly every second. Accepted runs and active downloads can finish. Audits record the actor, target, grant and response status.

SQL filters build and run history before pagination. Worker listings hide inaccessible run IDs. Built-in jobs and operational totals remain shared across accounts.

## ADR 014 · Project secrets

Admins can store values for Docker projects. AES-256-GCM uses a 32-byte master key and a fresh 12-byte nonce. Associated data binds the source ID, origin, branch, module, image and secret name. PostgreSQL stores the nonce and authenticated ciphertext. The API audits creation, rotation and removal and never returns the value.

After validating a version 2 workflow the worker requests the declared names once over local gRPC. The controller checks the run, worker, lease token, expiry, status and approved Docker configuration. The run supplies the project ID. A missing or undecipherable value prevents container startup. Changes apply at the next lookup.

Each step reads only its declared values from stdin, one per line, and exports them into its shell. Values stay out of Docker arguments and the source archive. The worker masks whole lines containing literal values and rejects artifacts containing them, even across chunk boundaries. Transformations can bypass literal checks. Trust all workflow authors because steps share a workspace and container. Keep both processes on a trusted host because local gRPC is unencrypted.

## ADR 015 · File retention

Automatic cleanup defaults to off per registered source. The first scan starts one minute after startup. Subsequent scans start one hour after the preceding scan ends. Recovery verification disables both dispatch and cleanup.

Age uses 24-hour days since completion. Pending and active runs are excluded. Newest completion wins, with higher IDs breaking ties. Queued cancellations consume no protected log slots. Separate artifact ranking counts only runs with SHA-256 values, protecting successful outputs through later failures. Each pass covers up to 100 runs per project, oldest new candidates first.

A preview hashes the policy version, run IDs, file types, sizes and path checks. This SHA-256 identifies the selection only. Manual cleanup rereads the saved policy and requires a matching preview. One controller serializes policy changes and manual and scheduled cleanup.

The controller commits expiry times and per-file deletion markers and records the decision before deleting files. Expiry remains effective after deletion failures. The next pass retries pending deletions and treats already absent files as complete after a crash. When automatic cleanup is off, preview and run again manually. Estimated bytes sum file lengths. Actual space reclaimed depends on the filesystem.

Cleanup touches only `build.log`, `artifact.bin` and `flowkernel-worker-linux-arm64` in numeric run directories under the administrator-controlled build root. It avoids links and recursive deletion. Open streams may finish. Step snapshots, run history, audits, Git caches and backups survive cleanup.

## ADR 016 · Managed HTTPS repositories

The controller persists admin registrations in PostgreSQL and reloads them alongside file entries. It rejects ID collisions and fixes each origin, branch, directory and Docker image at registration. A per-source lock keeps credential and state changes separate from commit verification and queue insertion. A generation counter detects concurrent edits.

The controller checks the exact HTTPS host and port and rejects redirects. AES-256-GCM protects the username and read token together, binding the credential purpose and project configuration as associated data. Only the Git process receives the URL-specific authorization header in its environment. Accounts able to inspect that environment must be trusted. Workers read a pinned local repository.

Rotation probes the replacement before saving. Pausing blocks new submissions while preserving accepted work and history. Forgetting credentials clears the active database entry’s authentication fields and pauses the source. Revoke the token at its provider as well.

## ADR 017 · Approved file deployments

A unique open request per project and environment serializes promotions on one controller. The request captures the immutable run, revision, digest and a fingerprint of the server-defined destination and health URL. Only administrators decide. Production separates requester and approver.

The controller stages a verified snapshot beside its destination and checks the previous release against its recorded digest. It commits a deployment intent before atomic replacement. A failed probe restores the previous copy independently of build retention. A crash with an unresolved intent triggers conservative rollback at startup. Failed recovery blocks further releases until an admin retries successfully. The deployment ledger retains the original approval, and audit events include the recovery outcome.

## ADR 018 · Signed GitHub deliveries

The controller authenticates each project’s raw JSON with HMAC-SHA256 and checks repository, event and branch rules. The inbox stores selected fields and a payload digest. Unique constraints on project plus delivery UUID and project plus digest prevent replay across restarts. The controller never accepts an origin, checkout command or status endpoint from a payload.

One background consumer rechecks the branch head under the source lock. It atomically cancels older webhook runs when enabled, queues the pinned build and associates it with the inbox row. Stale revisions cannot supersede newer work. Cancelling a running attempt invalidates lease renewal and rejects late completion. PRs from forks are ignored. Only same-repository Docker PRs matching explicit base and head rules qualify. The controller denies PR secret requests and promotions.

An optional hook platform uses the same source allowlist as manual pool selection. The hook cannot name a worker. An absent platform keeps the original local path. Worker selection comes from controller configuration alone. The delivery stores the initial run ID as its identity. History, secret resolution and promotion checks trace the single retry link back to that delivery. The status publisher and event list follow the replacement if present.

Status delivery uses a separate credential, no redirects and bounded retries. A newer build for the same project and SHA supersedes delayed reports. The database records the last acknowledged state. A crash after GitHub accepts a POST but before the local update can duplicate a status. Status reporting cannot alter a build result.

## ADR 019 · Verify ARM64 backups in isolation

An archive checksum alone cannot show whether PostgreSQL can restore the dump or whether the retained files match the restored records. The verifier starts a temporary PostgreSQL container from the image pinned in Compose, with no network connection or host mounts. It restores as the application role and streams the archive without extracting files. It checks the size and SHA-256 of each retained artifact, including both host Go builds and Docker workflows.

The verifier needs Docker access and spare disk for a second database. It starts no controller, so schedules, retention and GitHub reporting stay inactive. Full host recovery still requires a separate drill with configuration, keys and deployment destinations.

## ADR 020 · Named remote build workers

Manual builds can pin a worker identity and host platform. The controller reads a source allowlist and token digest per worker at startup. Poll checks the configured name and platform. The queue locks an eligible row and binds subsequent calls to its lease. A remote worker cannot claim local builds, GitHub deliveries or scheduled jobs. Local workers keep their existing shared storage path.

A remote worker receives the pinned project directory from Git over a loopback gRPC connection carried by SSH. It uses a temporary workspace and returns log chunks, final step state and artifact bytes. The controller derives filenames from build metadata, serializes writes with the run lock and verifies the final digest before success. A durable upload marker lets the controller clean incomplete artifacts after a terminal result.

The explicit target avoids silently running code on an unintended machine. An offline target can leave work queued. Lease loss interrupts running work without automatic replay. SSH tunnel lifecycle and worker process supervision remain operator responsibilities.

## ADR 021 · Platform pools and lease recovery

The queue stores the selected worker separately from the requested platform. A null platform keeps work local. A platform without a name opens the build to idle remote workers with matching project access. Each worker claims one run under the existing row lock. This pull model distributes work according to availability without trusting reported CPU load.

Platform builds can opt into one replacement on lease loss. A single SQL statement interrupts the original run, creates the linked attempt and copies immutable checkout metadata. Fresh run IDs isolate uploads. A unique retry link and the original status transition prevent duplicate replacements. Build failures do not use the generic job retry path. Operators must consider external side effects before enabling replay.

GitHub cancellation and lease recovery take the same transaction-scoped advisory lock before changing attempts. This prevents a replacement from appearing just after cancellation checked the original. The queue claim and heartbeat paths do not take that lock. The replacement remains subject to the original branch, commit, module, image, platform and PR policy.

The controller accepts an exact repeat of the last file chunk when its acknowledgement was lost. Conflicting content, gaps and stale leases remain invalid. Container deployments can opt into a second host-loopback port with the Compose overlay. Only trusted containers should join that network.

## ADR 022 · A repeatable first build

The quick-start project runs two local workers and a separate database on a loopback-only Compose stack. It generates credentials once and refuses to bootstrap new credentials over existing volumes. The installer builds the checked-out revision from a Git bundle. This preserves the commit identity across the console, source archive and build record.

The first-run guide uses the existing authenticated API. Admins explicitly review a commit before submitting work. The controller verifies stored artifacts and the browser independently compares downloaded bytes to the recorded digest. The demo uses the trusted Go builder and needs no Docker socket.

Native Linux AMD64 and ARM64 runners build and exercise the images independently. Version tag pushes publish a shared image index only after both checks pass. The operations package remains separate so the demo can stay small and avoid starting monitoring services by default.

## Starter projects

The web build imports an explicit list of files from `examples/ci`. The browser reads the selected workflow for its preview and creates the ZIP locally. The controller adds no archive endpoint and needs no new filesystem access. The same sources feed the Docker integration tests. Browser tests unpack every download and compare all file names and bytes, including the hidden workflow, against the checkout. Update the import list when adding files to a starter.

## Workflow discovery

Use the same administrator boundary, allowlist and transient Git authentication as managed repositories. Fetch a single branch into a temporary bare repository and inspect one commit using Git tree records. A bounded reader drains Git output while the process runs. Skip symlinks and submodules, and suppress drafts in directories containing a workflow. Remove the bare repository in a finally block, including Windows read-only object files.

Recognition is deterministic. Only fixed commands enter generated YAML. Node.js script names select templates without copying script bodies. No project code runs during inspection. The browser packages one reviewed draft with its repository-relative path to preserve the leading dot across platforms. The user commits it through their own Git workflow. Registration and build submission remain separate operations, with the existing commit check at submission.

## Worker dependency cache

The controller assigns a project, branch and module. Workers combine these with the resolved local image ID, registered image, workflow and dependency metadata. They pin the container to the inspected image. Cache-enabled sequential workflows run as a chain in the existing graph executor so both workflow versions can restore and collect data inside the same container lifetime. Workflows with secret requests are ineligible.

An operator supplies a private directory per trust domain. The worker streams normalized regular files into a bounded archive and atomically replaces one of 16 slots after successful steps and artifact collection. On read, the worker checks the entire key and payload checksum on the same open file before streaming it into container tmpfs. A collision can evict an entry without granting access. Direct mapping avoids a shared metadata service or global lock. It trades hit rate for bounded storage. Cache outcomes travel in the existing worker result and the console summarizes only successful reports. See [operating limits](build-cache.md).

## Runtime hints

Index version files and lockfile names separately from build markers so metadata-only directories do not consume the project limit. Follow parents only inside the selected Git tree. Lockfile names select known package managers without fetching lockfile contents. Fixed command templates and allowlisted numeric runtime families keep untrusted strings out of shell commands. When a lockfile belongs to an ancestor, a module checkout would omit it. Warn the operator and omit installation in that case.

## Workflow graph

The build detail panel polls the existing authorized step endpoint while a run is queued or running. The graph and list share one snapshot. A bounded layout pass groups nodes by their longest dependency chain, including forward references. Missing dependencies and cycles stop layout and leave the list available. Paths spanning multiple columns pass above the cards. Selection highlights immediate predecessors and successors without changing execution. The server remains the source of status and elapsed time.

## Project notifications

One active controller registers opaque identifiers for routes from a private file. A PostgreSQL trigger on terminal worker builds inserts a delivery record per matching route. Its composite key prevents duplicate scheduling for a run and route. This covers worker loss and cancellation without placing HTTP or SMTP in the transition path. The dispatcher claims a due row with a two-minute lease, performs I/O outside the transaction and updates only its own attempt. The receiver may observe duplicates across a crash. Removed destinations are disabled on startup. See [notification operations](notifications.md).

## Controller timezone

Resolve a single IANA timezone at startup and expose its ID through the session endpoint. The scheduler evaluates wall times in that zone and stores absolute instants. On startup, reconcile active future occurrences against the configured zone under row locks. Leave paused, archived and overdue schedules untouched so coalesced recovery still works. The console uses the session zone for timestamps and labels.

## Interrupted upload cleanup

Treat each remote upload marker as an independent retry unit. Keep the marker until database state is terminal and any unaccepted file has been removed. An I/O failure for a single run must not abort the directory scan. The controller retries every ten seconds. A loopback relay in the Docker integration test cuts the worker connection during an upload, then verifies retry identity, partial file cleanup and subsequent downloads.

## Worker pool visibility

Intersect the project's authorized targets with worker heartbeats by name and platform. Derive recent activity from the same project history already available to the viewer. This keeps the panel within existing access boundaries and avoids a global queue query. The panel cannot establish idle capacity or guarantee when a build will start.

## ADR 023 · Optional mutual TLS for remote workers

**Status** — Implemented for isolated trials. Keep SSH forwarding as the default until the multi-host and target resource checks below pass. See the [worker mTLS lab](worker-mtls.md).

**Problem** — A dropped SSH tunnel can interrupt uploads and require independent tunnel supervision. An operator may want a direct connection on a private network with the same registry, job and project restrictions.

**Transport boundary** — Retain the existing local endpoint and create a separate, explicitly enabled gRPC listener for remote clients. Never accept the controller's local worker token on it. Validate the controller name against a provisioned trust bundle and require a client certificate. Use the existing gRPC TLS facilities on each side. Reject incomplete configuration at startup. Never fall back to plaintext on a connection failure.

**Enrollment** — An administrator provisions the worker name, platform, source grants and initial token digest in the existing registry. The worker creates a private key locally and sends a certificate request through an authenticated administrative channel. An offline administrative command verifies the CSR signature, checks the requested identity against a TLS-enabled registry entry and issues a seven-day certificate with a single worker URI. The administrator authenticates the request sender separately. Keep the issuing key outside the running controller and all build mounts. The controller must match the presented identity and the existing worker token to the same active entry on each call. The certificate cannot grant project access. Local tokens, worker credentials and TLS key paths must stay out of child build environments.

**Rotation and failure** — Overlap old and new trust bundles during renewal. Maintain a per-worker serial and certificate fingerprint allowlist to retire a compromised credential independently of other workers. On revocation, stop accepting calls for that identity, let outstanding leases expire and retain the existing single-retry policy. Record identity, serial and outcome only. Rollback drains the direct listener and reconnects the same registered worker over SSH. No checkout metadata or artifact format changes are needed.

**Acceptance** — Use isolated controller and worker hosts. Check a valid build and reconnect during a large transfer. Reject missing, expired, untrusted and revoked client certificates, mismatched names, a local token on the direct endpoint and unauthorized sources. Exercise both renewal and rollback while unrelated workers continue building. Measure memory and CPU on the target ARM64 host before enabling this option in a deployment guide.

## ADR 024 · Drain workers at admission

Keep the worker registry under operator control on disk. The offline CLI prepares new registry files and shares validation with the certificate issuer. Only the controller's startup configuration grants worker access. Removing a registration preserves historical run references.

Store the drain flag on the worker row. Each poll updates that row and returns the current flag in the same transaction that claims a job. A drain request and a claim serialize on the row. An assignment committed first keeps its lease. When a drain commits first the worker continues to check in without receiving work. No flow changes the target of a queued named build.

Use optional protobuf fields on Poll and Heartbeat to report process samples. The server stores only the latest values per worker and hides them from non-admin sessions. The scheduler ignores self-reported resource values. Recovery fingerprints omit changing sample columns but retain the drain flag.

### Prefer a different worker after lease loss

Within the atomic claim query, exclude a fresh replacement from the previous worker's candidates for up to one second while a recently connected, idle peer can take it. Use the startup registry for platform and source grants and the database for activity and drain state. An idle peer is a preference, never a reservation. If it becomes busy or stops polling, the original worker can claim the job on a later poll. All candidates still pass the standard authorization checks. No extra retry or lease is created.

## ADR 025 · Negotiate artifact upload size

Each upload waits for the controller to validate the lease, lock the run, append bytes and acknowledge them. With fixed 256 KiB messages a 16 MiB file requires 64 successful calls. Preserve this ordered, one-in-flight protocol so a lost acknowledgement still requires checking only the last write.

An accepted artifact upload can advertise `Ack.artifact_chunk_bytes`. Workers start every file at 256 KiB. After a full chunk completes in under 750 ms with at least 1 MiB advertised, the next request can carry 1 MiB. At three seconds or more, or without support, the next request uses 256 KiB. Between thresholds the size stays the same. Timing includes retries. The bounds leave margin under the five-second RPC deadline and prevent a size change on every small timing fluctuation.

A retry always sends the original offset and bytes. It cannot split an ambiguous write after a timeout. A connection that slows abruptly can still exhaust the existing retry budget. The 64 MiB artifact limit, final digest verification and lease rules remain in force. Both gRPC listeners admit up to 1 MiB plus 8 KiB of envelope space per message. File-specific validation still limits logs to 256 KiB per request and step metadata to 64 KiB total. Larger requests cost more buffer memory per active stream.

Legacy clients ignore the additional acknowledgement field. A legacy server omits it, keeping a new client on small requests. The [paired benchmark](transfer-drill.md#compare-worker-revisions) uses the same controller with both worker versions.

## ADR 026 · Separate routine backups from cutover backups

A routine ARM64 backup attempts to restart the source controller on exit. During a migration this creates a window in which the source could accept more work after the snapshot. Use `backup.sh --keep-stopped` for a planned transfer. Only the default mode installs the exit handler that restarts the app. Both modes check that Compose no longer reports a running controller before dumping the database.

An operator must explicitly restart the source after a failed cutover. Stop the destination and reconcile its writes first. This flag controls one Compose project and cannot prevent an external supervisor or another administrator from starting a controller. Keep producers paused until the [recovery checks](recovery.md#arm64-migration) pass.

## ADR 027 · Verify deployment state alongside controller recovery

A database row can identify the last healthy release even when its destination file is missing. Deployment targets are operator-managed paths outside the builds volume. The [ARM64 migration drill](recovery.md#arm64-migration) therefore captures the fixture's installed bytes separately while the controller is stopped. It compares them with the source receipt and the restored artifact before approving a pending deployment. The standard backup format stays unchanged. Operators remain responsible for preserving target files, rollback copies and configuration.

The drill interrupts publication only after an independent probe reads the candidate. A controller restart must restore the previous bytes. While the probe is unavailable, the target stays blocked until an explicit retry verifies health. This separates file recovery from service readiness and prevents a successful database restore from masking an unusable deployment.

## ADR 028 · Check build inputs at the reviewed commit

Use the existing per-project Git lock and checkout path for an optional setup check. Require the same project write permission as manual submission. A remote check fetches the registered branch into the controller's bare cache and compares its head with the supplied revision. The check reads literal Git tree entries and leaves no permanent build ref. It does not create a run, materialize a worktree or invoke a project command.

Keep the worker responsible for workflow parsing, image enforcement and execution. A file check cannot attest to worker-local images or offline dependencies. A later submission rechecks the branch before pinning. Remote workers can come online after a job is queued, so availability warnings in Builds do not prevent submission. The guided demo waits for an accepting local worker.

## ADR 029 · Prepare dependencies outside the build queue

A cold Go compilation can consume the default three-minute budget before a worker publishes its first artifact. Keep network access under host operator control. Only explicit worker CLI commands can request module downloads or image pulls. Normal assignments retain the offline Go environment and Docker pull policy. The packaged images warm the bundled project during assembly. Remote hosts manage their own caches.

The controller resolves an operator-configured timeout by source ID at assignment time and reuses the existing timeout field. The worker applies that budget to transfers and execution. Sequential and parallel containers use the remaining whole seconds rounded up as a fallback if the worker disappears. The worker context handles normal cancellation and reports deadline expiry. A longer timeout occupies a worker slot longer, so projects inherit 180 seconds unless individually configured.

## ADR 030 · Prepare dependency snapshots outside workflow execution

A cache that is saved only after success cannot serve the first offline build of a project with external dependencies. Let a host operator import reviewed packages or explicitly use a separate package network. Only operator commands can select a network or repository. Workflow YAML supplies a cache profile. Build assignments retain their original isolation limits and cannot change the preparation policy.

Match the same project, branch, module, image reference, local image ID, manifests and workflow used at execution. Give prepared entries a separate bounded namespace. Prefer the exact prepared key over automatic entries. Publish only after the archive passes validation and its producer exits successfully. Preserve old reads and label new files with the project so an operator can account for local storage and clear one project's entries.

Inspecting a checksum alone cannot establish dependency completeness. An optional probe resolves packages in a fresh offline container using fixed commands. Package tools may evaluate project configuration, so both downloading and probing require reviewed code. Per-worker dashboard totals are historical observations. Current readiness requires running the probe on the selected host.

## ADR 031 · Keep first-build guidance advisory

Expose detected paths and the generated steps together so reviewers can compare the recommendation with the repository. Keep edits in browser memory and export only the reviewed module. Registration continues to use the committed workflow. Discovery needs no write token or execution privileges.

Workers sample runtime availability independently of scheduling. An optional protobuf message distinguishes older workers from a negative probe. Store nullable readings and show them only to administrators for online workers. A successful probe cannot guarantee the next build will succeed. Grants, scheduling, image verification and workflow validation remain authoritative. Log hints guide investigation and cannot trigger remediation.

## ADR 032 · Publish to pre-registered services over restricted SSH

Reuse the approval record, local verified artifact and recovery intent for remote publication. A separate SSH key per slot selects a forced receiver command. Only a fixed protocol header and the artifact cross the connection. The operator owns the container image, bind mount, Compose configuration and startup policy.

A file replacement on the controller does not establish which content the remote process loaded. Require a matching digest from service health after restart. Persist a per-slot operation fence before replacing remote content so a delayed apply cannot overwrite a completed restore. Retrying recovery is safe with the same deployment ID and digest pair. Restore failures remain visible and require reconciliation. This design accepts restart downtime and requires coordinated recovery of local and remote state.

## ADR 033 · Observe scheduled transfers outside the worker protocol

Worker names alone cannot distinguish a two-host trial from two processes on one host. Keep observation optional and separate from the build protocol. An operator binds each restricted SSH command to one worker PID and name. The controller-side client joins the observations with worker readiness from the console. A Linux boot fingerprint identifies the operating system instance. A second fingerprint includes the PID and process start time to detect replacements.

Use the same evidence checks during collection and offline replay. Stop on a missed observation or uncertain build response. Resuming after a gap would hide downtime and replaying a submission could duplicate work. Keep older unmonitored reports comparable only with each other. This design depends on trusted observers, requires no new worker credentials in the controller database and makes no claim about physical hardware placement.
