# FlowKernel API reference

Pipeline validation messages are in English. Clients should use HTTP status codes and structured fields for control flow.

Paths are relative to the local server at `http://127.0.0.1:8787`. The synchronous v0.1 endpoint `/api/demo` has been removed.

[Sessions](#sessions) · [Builds](#repository-builds) · [Sources](#managed-repositories) · [Access](#accounts-and-projects) · [Retention](#build-retention) · [Jobs](#runs) · [Pipelines](#pipelines) · [Metrics](#operations)

## Sessions

1. Call `GET /api/session` and retain the cookie. The response includes `username`, `role`, `csrf` and the controller IANA `timezone`.
2. Post form fields `username` and `password` to `/api/login` with the CSRF value in `X-CSRF-TOKEN`.
3. Fetch the session again after login and use the refreshed token for writes. End the session with `POST /api/logout`. The GitHub webhook authenticates separately with HMAC.

The following PowerShell example uses the initial local admin password and submits a built-in pipeline.

~~~powershell
$base = 'http://127.0.0.1:8787/api'
$session = Invoke-RestMethod "$base/session" -SessionVariable web
$login = @{username='admin'; password=(Get-Content .data/admin-password.txt -Raw).Trim()}
Invoke-RestMethod "$base/login" -WebSession $web -Method Post -Body $login -Headers @{'X-CSRF-TOKEN'=$session.csrf}
$session = Invoke-RestMethod "$base/session" -WebSession $web
$headers = @{'X-CSRF-TOKEN'=$session.csrf}
$yaml = Get-Content examples/parallel.yaml -Raw
$uri = 'http://127.0.0.1:8787/api/pipelines'
$result = Invoke-RestMethod $uri -WebSession $web -Headers $headers -Method Post -ContentType 'text/plain;charset=UTF-8' -Body $yaml
Invoke-RestMethod "$uri/$($result.id)" -WebSession $web
~~~

## Repository builds

| Request | Result |
| --- | --- |
| `GET /api/builds/sources` | Accessible IDs, branches, project directories, approved images and effective `timeoutSeconds` (default 180). Writable sources include a `targets` array of permitted worker names and platforms. Origins stay private. |
| `GET /api/builds/source?source=upstream` | Current branch revision. The default source is local `flowkernel`. |
| `POST /api/builds/preflight` | Project write access and CSRF required. Supply JSON `source` and full `revision`. Returns the same revision and a file status. No job or pinned build ref is created. Malformed revision 400, read-only project 403, inaccessible project 404, moved branch 409, paused project 423, busy source 429, Git error 503. |
| `POST /api/builds` | Send JSON fields `source` (default `flowkernel`) and `revision`. Send either `worker` for a named target or `platform` for an [automatic pool](remote-workers.md). Omit both for local execution. Optional `retryOnDisconnect: true` enables one retry on lease expiry for a platform build only. Invalid or disallowed target 400. Returns 202 and a run ID. Unknown source 404, moved branch 409, busy source 429, Git error 503. |
| `GET /api/builds?source=upstream` | Successful cached Docker runs include `Docker workflow passed · cache hit` or `Docker workflow passed · cache miss` in `output`. Latest 50 accessible builds with branch, module, commit, planned `target_worker` and `target_platform` (null for local), actual `worker_name`, `attempt`, `retry_of`, remaining retry flag `retry_on_disconnect`, image, artifact name, status, size and SHA-256. Omit the filter to include all accessible sources. |
| `GET /api/builds/{id}/steps` | Version 2 snapshots contain `id`, `name`, `needs`, `status` and `elapsedMs`. Missing snapshot returns an empty array. Unknown run returns 404. |
| `GET /api/builds/{id}/events` | SSE `chunk` events carry Base64 bytes and log offsets as IDs. Resume with `Last-Event-ID`. The `end` event reports final status. |
| `GET /api/builds/{id}/artifact` | Download verified output from a successful run. Test-only builds return 404, missing recorded files 410 and digest mismatches 409. |
| `POST /api/builds/github` | Validate push signature, repository, branch and commit. Deduplicate by delivery ID. |

Preflight is an explicit, advisory check. For example, send `{"source":"upstream","revision":"<40 lowercase hex characters>"}`. A successful inspection returns HTTP 200 with `revision` and one of these `status` values.

| Status | Meaning |
| --- | --- |
| `FOUND` | The expected manifest exists as a regular file at this revision. |
| `MODULE_MISSING` | The registered module path is absent or is not a directory. |
| `GO_MODULE_MISSING` | The host build directory lacks `go.mod`. |
| `IMAGE_REQUIRED` | A host project contains a Docker workflow. |
| `WORKFLOW_MISSING` | The Docker build directory lacks `.flowkernel.yml`. |
| `NOT_REGULAR` | The expected manifest is a link, directory or other non-regular entry. |
| `WORKFLOW_SIZE` | The workflow is empty or exceeds 16 KiB. |

The check does not parse YAML, execute code or reserve a worker. Submitting the build still checks the revision independently.

GitHub ingestion defaults to off. Set `FLOWKERNEL_GITHUB_REPO` to `owner/repository` and `FLOWKERNEL_WEBHOOK_SECRET` to at least 32 characters. This legacy webhook targets only the built-in project and requires a matching local `main` commit. The local listener binds to loopback. For other projects use [project webhooks](#github-events).

## Managed repositories

All `/api/admin/` endpoints require an admin session. Include the CSRF token on writes.

- `GET /api/admin/sources` returns console registrations in `items`, allowed `hosts` and `canEncrypt`. Each item reports `source`, `enabled`, `allowed`, `generation` and `authenticated`. The last field indicates stored credentials. Use `check` to test connectivity.
- `POST /api/admin/sources/analyze` accepts `origin`, `branch`, `module` (use `.` for root) and optional `username` and `token`. Returns `revision`, `existing` directory names and `drafts` containing `module`, `stack`, `marker`, `image`, `yaml`, `note`, `inputs` (detected paths), `commands` (ordered scripts) and `cache` (empty when omitted). Empty results are valid. No registration, push or build occurs. Invalid input returns 400, blocked hosts 403, oversized metadata 413, busy slots 429 and Git or credential failures 503. See [limits](discovery.md#boundaries).
- `POST /api/admin/sources` accepts a `source` object containing `id`, `origin`, `branch`, `module` and `image`. For private repositories add top-level `username` and `token` fields. The controller probes the branch and returns 201 with `source` and `revision`.
- `POST /api/admin/sources/{id}/{action}` requires the current `generation`. Refresh it after changes. A blocked host returns 403, conflicting ID or generation 409, and ordinary revision queries or new builds on a paused project 423.

| Action | Effect |
| --- | --- |
| `check` | Probe the branch and return its revision. |
| `pause` | Block new builds. Keep accepted work and history. |
| `resume` | Probe the current connection before enabling submissions. |
| `rotate` | Test the supplied `username` and `token` before replacement. |
| `forget` | Clear stored credentials and pause. Revoke the token separately at the provider. |

## Accounts and projects

| Request | Result |
| --- | --- |
| `GET /api/admin/users` | Accounts with passwords omitted. |
| `POST /api/admin/users` | Create an account with `username`, `password` and `role`. |
| `POST /api/admin/users/{username}` | Update `role` and `enabled` together. |
| `GET /api/admin/projects` | Grants with `username`, `source` and `role`. |
| `POST /api/admin/projects/{source}/{username}` | Set `role` to `VIEWER`, `OPERATOR` or `NONE`. |
| `GET /api/admin/secrets` | List `source_id`, `name` and `updated_at`. |
| `POST /api/admin/secrets/{source}/{name}` | Create or replace a secret via `value`. |
| `POST /api/admin/secrets/{source}/{name}/remove` | Delete by name. |
| `GET /api/admin/audit` | Latest 100 entries, optionally filtered by `actor`. |

Usernames match `[a-z][a-z0-9_-]{2,31}`. Audit identities `anonymous` and `github` are reserved. Passwords require at least 12 characters and at most 72 UTF-8 bytes.

Admins can access every project. All other accounts need explicit grants, including for the built-in source. Unauthorized resources disappear from lists and return 404 on direct lookup. Viewers receive 403 on submission or cancellation. Granting project operator rights to an account viewer returns 409. Sign in again after permission changes.

Docker projects support up to 16 distinct secrets per version 2 workflow. Request them in each step’s `secrets` array. Names match `FK_[A-Z][A-Z0-9_]{0,47}`. Values require 8–4,096 printable ASCII characters including at least one non-space character. Saving without a master key returns 503. Host builds cannot register secrets.

## Build retention

Use the admin path `/api/admin/retention/{source}`.

| Method and suffix | Request and response |
| --- | --- |
| `GET` | Read `logDays`, `artifactDays`, `keepLast`, `enabled` and `generation`. |
| `POST /preview` | Send a proposed policy. Receive up to 100 runs in `items`, plus `bytes`, `more` and `token`. Files remain unchanged. |
| `POST /save` | Send `policy` and the preview `token` to obtain a new generation. |
| `POST /run` | Send the saved policy’s preview `token` to clean up now. Returns `runs`, `pending` and `deletedBytes`. |

Choose 0–3,650 days per file type. Zero keeps files indefinitely. Protect 1–1,000 recent runs. Automatic cleanup covers future matches and requires a finite lifetime for at least one type. Invalid policies return 400, unknown projects 404 and stale generations or selections 409.

Build lists include `log_expired_at` and `artifact_expired_at`. Expired logs and downloads return 410 to authorized users. Other users still receive 404. Filter audits by `system:retention` for scheduled cleanup.

## Runs

| Request | Result |
| --- | --- |
| `POST /api/runs?job=inventory` | 202 and a new ID. Unknown jobs return 400. |
| `GET /api/runs` | Latest 100 accessible runs by descending ID. |
| `GET /api/runs/{id}` | Run details or 404. |
| `POST /api/runs/{id}/cancel` | 204 for queued cancellation, otherwise 409 for an ineligible run. |

`inventory` reports OS, architecture, logical CPU count and Go version. Use `success`, `failure` and `slow` to reproduce success, failure and timeout. A `QUEUED` job can become `CANCELLED` or `RUNNING`. Running jobs finish as `SUCCEEDED`, `FAILED`, `TIMED_OUT` or `INTERRUPTED`.

Rows include `id`, `job`, `status`, `created_at`, `started_at`, `finished_at`, `elapsed_ms`, `exit_code`, `output` and `worker_name`. Unavailable timestamps and exit codes are null.

## Schedules and retries

Immediate and scheduled jobs accept `priority` (0 low, 1 normal, 2 high) and `retries` (0–3). Defaults are 1 and 0 respectively.

| Request | Result |
| --- | --- |
| `POST /api/schedules` | Supply `job` and `cron` query parameters. Returns 201 and a schedule ID. |
| `GET /api/schedules` | Unarchived schedules and next occurrences. |
| `POST /api/schedules/{id}/pause` | Clear the next occurrence and return 204. |
| `POST /api/schedules/{id}/resume` | Compute the next future occurrence and return 204. |
| `POST /api/schedules/{id}/remove` | Archive and return 204. Preserve queued runs and history. |

Cron uses seconds, minutes, hours, day, month and weekday in `FLOWKERNEL_TIMEZONE` (default `Asia/Seoul`). The controller validates the IANA ID at startup. Both anonymous and authenticated sessions report the effective zone for console formatting. URL-encode expressions such as `0 0 9 * * *` for daily 09:00. Attempts begin at 1. `retry_of` points to the previous attempt and `available_at` is the earliest claim time. `schedule_id` identifies the schedule and the initial run’s `scheduled_at` records the due time.

## Workers

`GET /api/workers` returns `name`, `platform`, `last_seen`, `online` and `active_id`. Six seconds of silence marks a worker offline. HTTP responses omit lease tokens. For administrators, online workers may report booleans `go_installed`, `docker_reachable` and `cache_configured`. Treat missing or null values as unknown. See [worker checks](remote-workers.md#worker-environment-checks).

The [gRPC contract](../server/src/main/proto/worker.proto) defines `Poll`, `Heartbeat`, `ResolveSecrets` and `Complete`. Local workers authenticate with the controller token. Each remote worker uses its own token and registered source grants. Keep unencrypted gRPC on loopback, port 9797 in development.

A registry entry with `requireTls: true` uses the [dedicated mTLS listener](worker-mtls.md) exclusively. The controller requires a matching URI, serial and certificate fingerprint for each RPC. Certificate rotation does not alter project permissions or lease identity. An omitted flag retains the existing loopback path. The registry rejects duplicate and unknown fields.

### Worker registration

The [worker registry command](remote-workers.md#prepare-a-registry-change) reads and validates the controller JSON format. It requires unique remote names and token digests, explicit project grants and an explicit transport when adding a worker. It writes only to a new path. The operator chooses when to install a registry and restart the controller. The web API never receives the registry or token digests.

### Replacement routing

When an automatic build loses its lease and the workflow opted into one retry, prefer an idle peer for the first second of the replacement. The peer must have polled within two seconds, match the platform, hold the source grant and be accepting work. This restriction applies only to the original worker and ends immediately when no peer meets those conditions. The queue keeps its existing priority and submission order among eligible runs.

### Worker maintenance

`GET /api/workers` includes the persistent `draining` flag. Admin sessions receive the latest reported `heap_bytes`, `go_max_procs` and `goroutines`. Missing samples and non-admin requests return null for these fields. Check `online` before displaying a live sample.

Admins can send `POST /api/admin/workers/{name}/drain` or `POST /api/admin/workers/{name}/resume` with a session CSRF token. Both actions are idempotent and audited. A known worker returns 204, an unknown worker returns 404 and authenticated non-admins receive 403. Draining affects future assignments only.

## Pipelines

| Request | Result |
| --- | --- |
| `POST /api/pipelines/validate` | Validate and return topologically sorted steps without creating history. |
| `POST /api/pipelines` | 202 and a pipeline ID or 400 with a validation error. |
| `GET /api/pipelines` | Latest 50 pipelines. |
| `GET /api/pipelines/{id}` | Original YAML and all attempts per step or 404. |

Send YAML as `text/plain;charset=UTF-8`. A name has at most 80 characters. Provide 1–32 steps with IDs matching `[A-Za-z][A-Za-z0-9_-]{0,39}`. Select a registered `job` and list predecessors in `needs`. Omit dependencies for roots. Optional `priority` and `retries` follow job limits. Unknown fields, duplicate keys, cycles and missing predecessors fail validation. Keep secrets out of saved definitions.

## Operations

All signed-in roles can read `GET /api/operations`. The response includes `recordedAt`, queue counts for ready, retrying, waiting and active work, longest wait in seconds, registered and online workers, hourly completed attempts and P95 latency in milliseconds. The `buckets` array covers twelve five-minute intervals, oldest first.

`GET /actuator/prometheus` requires a dedicated Bearer token. Development generates `.data/metrics-token`. Keep it separate from console sessions and workers.

## Deployments

- `GET /api/deployments?source=node` lists enabled environment names and the latest 50 decisions for a readable project, prioritizing open requests.
- `POST /api/deployments` requires project write access. Send `run`, `sha256` and `environment` for a successful, unexpired output. Returns 201 with the request ID. Conflicting requests return 409.
- `POST /api/admin/deployments/{id}` accepts `sha256` and an `action` of `approve`, `reject` or `retry` (failed recovery only). Production self-approval returns 403. Inspect the returned status even on HTTP 200. Possible outcomes include SUCCEEDED, FAILED, REJECTED, ROLLED_BACK and ROLLBACK_FAILED.

The same API supports [registered remote services](remote-deployment.md). Only host configuration can select a remote slot. Remote health checks require the served digest. Approval is synchronous and can include SSH transfer, restart, health retries and rollback. After a client timeout, read deployment history before taking further action.

## GitHub events

Configure [per-project hooks](../README.md#github-automation) independently of the legacy endpoint. POST JSON to `/api/github/{source}` with `X-GitHub-Event`, a UUID in `X-GitHub-Delivery` and `X-Hub-Signature-256` containing `sha256=` plus the lowercase hexadecimal HMAC of the raw body. This route does not use session authentication.

A ping or filtered event returns 204. Accepted events return 202 and a receipt ID. Invalid signatures return 401, repository mismatches 403, missing hooks 404, delivery conflicts 409 and oversized bodies 413. Pull request actions are opened, reopened, synchronize and ready_for_review.

A hook can set `platform` to an authorized remote platform and `retryLostLease` to true for a single replacement after disconnect. Both fields are optional. Retry requires a platform. Payloads cannot choose the worker. The delivery points to the latest attempt and build history retains both attempts. Both have the original PR restrictions.

Use `GET /api/builds/github/events?source=node` with project read permission. Each receipt includes its branch, SHA, optional PR number, run ID and last reported status. RECEIVED awaits a fetch. STALE means the head moved. FETCH_FAILED indicates checkout failure, DISABLED an unavailable policy. SUBMITTED means reporting is off. QUEUED awaits publication or completion. REPORTED, SUPERSEDED and REPORT_FAILED are terminal reporting states. Resolve configuration problems and send a new event to request another build. Build history includes github_event, pr_number and github_status.

## Worker pool summary

For automatic routing, show online status only for targets eligible for the selected project and platform. Count queued and assigned attempts from the latest 50 project builds, excluding named targets. Warn when all eligible workers are offline. Submission remains available to authorized users.
