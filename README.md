![FlowKernel — A self-hosted CI/CD server. From a pinned commit through a worker to a build artifact.](docs/build-flow.svg)

<p align="center">
  <strong>Self-hosted CI/CD that drafts a workflow from your Git repository.</strong><br>
  Choose a module, review the YAML and build on your own workers.
</p>

<p align="center">
  <a href="#why-flowkernel">Why FlowKernel?</a> &nbsp; · &nbsp;
  <a href="#whats-new-in-v0340">What’s new</a> &nbsp; · &nbsp;
  <a href="#quick-start"><strong>Quick start</strong></a> &nbsp; · &nbsp;
  <a href="#add-a-repository">Add a repository</a> &nbsp; · &nbsp;
  <a href="#github-automation">GitHub</a> &nbsp; · &nbsp;
  <a href="#deploy-an-artifact">Deploy</a> &nbsp; · &nbsp;
  <a href="#architecture">Architecture</a> &nbsp; · &nbsp;
  <a href="#benchmark">Benchmark</a> &nbsp; · &nbsp;
  <a href="#operations">Operations</a> &nbsp; · &nbsp;
  <a href="#roadmap">Roadmap</a> &nbsp; · &nbsp;
  <a href="#community">Community</a>
</p>

<p align="center">
  <a href="https://github.com/mytrashcan/FlowKernel/actions/workflows/release.yml"><img alt="Native AMD64 and ARM64 quick-start checks" src="https://github.com/mytrashcan/FlowKernel/actions/workflows/release.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/mytrashcan/FlowKernel/actions/workflows/quality.yml"><img alt="Code quality checks" src="https://github.com/mytrashcan/FlowKernel/actions/workflows/quality.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/mytrashcan/FlowKernel/actions/workflows/migration.yml"><img alt="ARM64 migration on main" src="https://github.com/mytrashcan/FlowKernel/actions/workflows/migration.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/mytrashcan/FlowKernel/actions/workflows/docker.yml"><img alt="Docker integration tests on main" src="https://github.com/mytrashcan/FlowKernel/actions/workflows/docker.yml/badge.svg?branch=main"></a>
</p>

**[Latest release](https://github.com/mytrashcan/FlowKernel/releases/latest)** · [First build guide](docs/quickstart.md) · [Compare CI tools](docs/compare.md) · [Benchmark results](docs/demo-resources.md)

## Why FlowKernel?

**Which part of this repository should I build, and what will run?** Give FlowKernel an HTTPS Git URL and a branch. It finds supported projects, shows the commit it inspected and drafts a workflow for each module that needs one.

![FlowKernel finds Go and Node.js modules, preserves the root workflow and exports web/.flowkernel.yml](docs/discovery.gif)

*One repository, two drafts. Select the Node.js app, review the commands and download a ZIP with the file in the right directory. Recorded locally with pauses adjusted and highlights added.* [Step-by-step guide and still image](docs/discovery.md)

- **Review before you run.** Analysis leaves existing workflows alone. It runs no project commands and needs no Git write access. You decide what to commit.
- **Keep scheduling on your own network.** Start manually or route [GitHub events](#github-automation) to an authorized worker pool, including Linux ARM64.
- **Check the result.** Follow the pinned revision through the build, verify the artifact digest and [deploy the reviewed output](#deploy-an-artifact).

Start with trusted repositories. The demo builds the Go worker. Container workflows need a separate Docker-capable worker with the image and dependencies ready offline. [Compare the setup with Jenkins, GitHub Actions and Woodpecker](docs/compare.md).

## Quick start

Use Linux AMD64 or ARM64 with Docker Compose v2, or WSL with Docker integration. The demo starts PostgreSQL, the console and two local workers.

**[Try the v0.34.0 demo](https://github.com/mytrashcan/FlowKernel/releases/tag/v0.34.0)** · Download `FlowKernel-v0.34.0.tar.gz` and `SHA256SUMS`, then [verify and start the release](docs/quickstart.md#start-from-a-published-release). The installer includes the Git history for the demo.

**[Deploy on Linux ARM64](infra/arm64/DEPLOY.md#first-start)** · For backup scripts and monitoring, download `FlowKernel-0.34.0-linux-arm64.tar.gz` and its `.sha256` file from the [release](https://github.com/mytrashcan/FlowKernel/releases/tag/v0.34.0). This package includes the cutover backup script.

To build the demo from the current source instead, run the following in a terminal with Git installed.

```sh
git clone https://github.com/mytrashcan/FlowKernel.git
cd FlowKernel
sh quickstart.sh
sh quickstart.sh password
```

Open [127.0.0.1:8787](http://127.0.0.1:8787/) as **admin** using the printed password. Choose **Review source → Run demo build → Verify artifact**. The first run downloads dependencies. The demo builds FlowKernel’s Go worker without a separate Git account. [Watch the demo build](docs/first-run.gif).

Run `sh quickstart.sh stop` to stop the demo and keep your data. See [installation and recovery notes](docs/quickstart.md#manage-the-demo) for port conflicts, credentials and restart instructions.

![Build history with a remote worker selected, Go tests, commit and verified ARM64 download](docs/build-console.png)

*Three worker processes on one Windows test host. The satellite worker builds a Linux ARM64 binary using only the source snapshot sent by the controller.*

| What you need | Where to start |
| --- | --- |
| Try CI locally without Docker | [Build the Go worker](#run-locally) from the current commit. |
| Test a project in your own toolchain | [Choose an example](#inside-a-build) and run sequential or [parallel steps](#parallel-builds) in a preloaded Linux image. |
| Operate a shared instance | [Grant project access](#operations), [manage secrets](#project-secrets) and [preview file cleanup](#build-retention). |

## v0.42.0 stabilization · Unreleased

The development build validates pilot records before replay, checks the installed file through the same descriptor used to hash it, and reports interrupted console responses without a traceback. The ARM64 transfer trial identifies missing worker samples by process and checks free space before each batch. See the [upgrade checklist](docs/releases/v0.42.0.md).

## In development · Remote deployments

[Publish an approved file to a remote Docker container or Compose service](docs/remote-deployment.md). A restricted SSH key selects a preconfigured service. FlowKernel checks the digest reported by the restarted service and restores the previous file on failure.

## In development · First build

[Review the detected project files](docs/discovery.md), edit the suggested image, cache and commands, then download the workflow for your branch. In Builds, check the selected commit, worker readiness and latest run. Administrators can see which workers report Go or Docker availability.

[Prepare a Docker project before the first build](docs/offline-dependencies.md). Import approved packages or explicitly fetch npm, pip, Go, Maven or Gradle dependencies on a dedicated network. Verify resolution in a separate offline container. Inspect project storage on each worker and compare per-worker cache hits in Builds.

## In development · Recovery

[Verify a planned ARM64 cutover](infra/arm64/DEPLOY.md#verify-a-planned-cutover). Compare private Git access and retained downloads on both sides of a restore, then verify a new build on a named worker.

## What's new in v0.34.0

**Prepare a worker before the first build.**

Check offline Go dependencies and Docker images on the machine that will run the job. Warm the Go compiler cache without running project tests, then compare cold and warm output hashes. Operators can set a timeout for each project with `FLOWKERNEL_BUILD_TIMEOUTS=flowkernel=420,web=240`. The Builds page shows the effective limit.

[Worker commands and measurement method](docs/build-cache.md#prepare-a-worker) · [Controller setup](infra/arm64/DEPLOY.md#build-timeouts)

## First build guide

**Check a project before you queue the first build.** Start with the bundled Go worker, connect a trusted repository or browse runnable examples. The guide shows which local workers can accept jobs and waits if they are all draining.

![Quick start with the demo, repository connection and starter examples](docs/first-build.png)

1. **Connect repository** opens the analysis form. Enter an HTTPS URL and branch, review the suggested workflow and commit it when ready.
2. **Verify and register** opens the project in Builds. Registration leaves the queue untouched.
3. **Check setup** looks for the build directory and a regular `go.mod` or `.flowkernel.yml` at the reviewed commit. If the branch moved, refresh the commit and review it again.

For Docker projects, select a Docker-capable worker with the image and dependencies ready offline. The file check does not parse YAML or inspect worker images.

[First-build troubleshooting](docs/quickstart.md#troubleshooting-the-first-build) · [Release notes and upgrade checklist](docs/releases/v0.34.0.md) · [Previous release](docs/releases/v0.33.0.md)

## Starter projects

Open **Quick start → Browse examples**. Preview the workflow and download a ZIP with source files ready to commit. [Try the Node.js walkthrough](docs/quickstart.md#starter-projects) or pick a stack below.

The demo runs the bundled Go build. To execute a starter, use a trusted Docker worker with its image preloaded.

## Inside a build

Choose a registered repository and select **Test & build**. FlowKernel fetches the branch, checks the commit you reviewed, and queues a job in PostgreSQL. A Go worker runs your project’s commands in a fresh Linux container. The console streams logs as the build runs. The server checks the artifact’s size and SHA-256 before sending a download.

| Project | Workflow | Result |
| --- | --- | --- |
| [C17](examples/ci/c) | [Compile with GCC and test line counting](examples/ci/c/.flowkernel.yml) | `line-count` |
| [C++20](examples/ci/cpp) | [Compile with G++ and test word counting](examples/ci/cpp/.flowkernel.yml) | `unique-words` |
| [Java](examples/ci/java) | [Compile, test and package](examples/ci/java/.flowkernel.yml) | `app.jar` |
| [Node.js](examples/ci/node) | [Test and build a static page](examples/ci/node/.flowkernel.yml) | `index.html` |
| [Parallel checks](examples/ci/dag) | [Run independent checks and combine their output](examples/ci/dag/.flowkernel.yml) | `report.txt` |
| [Python](examples/ci/python) | [Run unit tests](examples/ci/python/.flowkernel.yml) | Logs only |

These are working examples. To build a different stack, choose a compatible image and commit a `.flowkernel.yml` file in the configured project directory.

```yaml
version: 1
image: node:22-bookworm-slim
steps:
  - name: Test
    run: node --test
  - name: Build
    run: node build.mjs
artifact: dist/index.html
```

Each step gets a fresh `/bin/sh -e` process in the same workspace. Version 1 runs sequentially and stops on the first failure. Omit `artifact` for checks that produce no download. The [Docker integration tests](.github/workflows/docker.yml) run the examples through both the worker and the HTTP API.

**Scope** · FlowKernel runs one controller with local workers and optional remote workers for trusted repositories. It uses its own workflow format. GitHub Actions files and unreviewed pull requests are outside this version’s scope.

## Run locally

On **Windows x64**, install Git, PowerShell 7, Node.js 22.13+ (22.x) or 24+ and npm. Make sure `curl.exe` and `tar.exe` are on your PATH.

```powershell
git clone https://github.com/mytrashcan/FlowKernel.git
cd FlowKernel
./scripts/dev.ps1 -Run
```

The first run downloads and verifies the JDK, Maven, Go and PostgreSQL, builds the React console, runs the tests, then starts the server and two workers.

The English console opens **Builds** when you have access to a repository. Accounts without a project start in **Run history**. First-time demo administrators still see the guided build. Cron and console timestamps use `Asia/Seoul` by default. Set `FLOWKERNEL_TIMEZONE` to an IANA ID such as `UTC` or `Europe/Paris` and restart the controller to change both. Invalid IDs stop startup. Future schedule times are recalculated, and overdue schedules remain due. The default demo builds FlowKernel’s own Go worker locally. For a containerized project, [add a repository](#add-a-repository).

1. Open [localhost:8787](http://127.0.0.1:8787/) and sign in as `admin`. The initial password is in `.data/admin-password.txt`.
2. Open **Builds** and select **Test & build**. The console shows the current local `main` commit.
3. Follow the live test output. If the tests pass, download `flowkernel-worker-linux-arm64-<run-id>` and compare its hash with the one shown in the console.

```powershell
$runId = 31  # Replace with the run number shown in the console
Get-FileHash "$HOME/Downloads/flowkernel-worker-linux-arm64-$runId" -Algorithm SHA256
```

Prefer a scripted check? With the server running, open a second terminal in the repository and run `node scripts/verify-ci.mjs`. It submits a real build and checks the Git revision, streamed log offsets, file size, SHA-256 and ARM64 ELF header.

> [!IMPORTANT]
> Only build trusted code. The built-in Go demo runs on the host. Docker workflows run without host mounts or network access, but the worker itself needs access to a Docker daemon. Keep the console on loopback and protect `.data/`, which contains plaintext local credentials, database files and build output.

## Add a repository

### Generate a workflow

Open **Quick start → Connect repository** or **Administration → Repository management → Add repository**. Enter the HTTPS URL and branch, then choose **Analyze repository**. Select a directory and toolchain, review the commands and download the ZIP. The console fills the module and image. Follow the [guided first build](docs/quickstart.md#analyze-your-own-project) to commit the workflow and check the selected revision.

![Discovery preview for a Node.js subproject with an existing root workflow](docs/discovery.png)

[Detection rules and example](docs/discovery.md) · Maven, Gradle, Node.js, Go, Python, Rust, CMake, C and C++. Existing workflows are preserved. Prepare dependencies for offline execution on a trusted Docker worker.

### Connect a public or private repository from the console

1. Preload the workflow's Docker image on the worker. As an admin, open **Administration → Repository management → Add repository**.
2. Enter a unique project ID, the final HTTPS clone URL, the branch, the build directory (use `.` for root) and the exact image. For private Git, choose **Read token** and supply a username and a repository-scoped read token over a protected connection.
3. Choose **Verify and register**. FlowKernel checks the branch before saving. Grant project access and review the commit in Builds. No restart is needed.

The server accepts exact hosts from `FLOWKERNEL_GIT_HOSTS` (default `github.com`, comma-separated, include explicit ports). Redirects are disabled. Set `FLOWKERNEL_GIT_CA_FILE` to a trusted PEM bundle for internal Git. The server encrypts credentials with the master key (`FLOWKERNEL_MASTER_KEY`) and passes them to Git only during the connection check or fetch. Build steps never need the clone token.

**Pause** blocks new builds and preserves queued work and history. **Rotate** checks the replacement before saving it. **Forget** clears the stored credentials and pauses the project. Revoke old tokens at the Git provider separately. Use a new ID to change the URL, branch, directory or image.

### Configure local paths or public HTTPS repositories at startup

To try the bundled Java example, start a Linux Docker engine, make the Docker CLI available to the worker and run `docker pull eclipse-temurin:21-jdk-jammy`. Add this entry to `.data/sources.json` and restart FlowKernel. Use an array even for a single project.

```json
[
  {
    "id": "java-demo",
    "origin": "https://github.com/mytrashcan/FlowKernel.git",
    "branch": "main",
    "module": "examples/ci/java",
    "image": "eclipse-temurin:21-jdk-jammy"
  }
]
```

For C or C++, preload `gcc:14-bookworm` and set `image` to that value. Use `examples/ci/c` or `examples/ci/cpp` as the module, with a separate ID for each. The executables target the Linux container’s native architecture. A download may need `chmod +x` before running on a compatible Linux system.

Choose **java-demo** in the Builds tab, review the displayed commit and start a build. A changed branch returns HTTP 409 without queuing a different commit. Each source has a separate view of its last 50 builds.

- **Source** — Use one lowercase ID per project directory and branch. Set `origin` to an absolute local Git path or public HTTPS URL. Use `.` for the repository root. Keep credentials out of URLs.
- **Image** — The administrator registers an image and the workflow must name the same image. Preload it on the Docker host. Prefer a digest for reproducibility. The image needs `/bin/sh`, `tar`, `timeout`, `cat`, `mkdir` and your toolchain.
- **Dependencies** — Containers run offline. Prepare dependencies in the image, vendor them in the repository or use a project that needs only the standard library. The examples require no package downloads during a build.
- **Limits** — One CPU, 1.5 GiB RAM, 128 processes, 1 GiB temporary workspace, 180 seconds per build by default. Workflows support 1–24 steps and one optional, nonempty file up to 64 MiB. A directory can be archived by a build step. Source snapshots are limited to 32 MiB and exclude submodule checkout and symlinks.
- **Compatibility** — Entries without an image retain the v0.10 trusted host Go builder. A project with a workflow file requires an approved image. A Docker failure never retries the commands on the host.
- **Access** — Set `FLOWKERNEL_SOURCES` to use a different configuration file. Admins grant access per source. Other accounts start with no project access, including the built-in project. Configure [GitHub automation](#github-automation) separately for each source.

For a local integration check, run `./scripts/pg-tools.ps1` and `node scripts/verify-sources.mjs` after building. To include the Docker examples, preload `gcc:14-bookworm`, `eclipse-temurin:21-jdk-jammy`, `node:22-bookworm-slim` and `python:3.13-slim` and set `$env:FLOWKERNEL_TEST_DOCKER='1'`. The check uses temporary Git repositories, a separate database and a loopback HTTPS Git server with an ephemeral certificate generated by OpenSSL.

## Build notifications

Send a terminal build status to Slack, Discord or an SMTP inbox. Select projects and optionally restrict a route to failures. The controller persists pending messages and retries failed deliveries. Notifications start disabled. See [configuration, retries and local verification](docs/notifications.md).

## Dependency cache

Add `cache: npm`, `go`, `maven`, `gradle`, `pip` or `cargo` to a Docker workflow and set `FLOWKERNEL_CACHE_DIR` on a trusted worker. The worker restores a private copy for the project, branch, module, image and dependency inputs. The build history compares cold and warm runs. Networking stays disabled, so prepare dependencies for a cold build first. See [cache setup, isolation and limits](docs/build-cache.md).

## Parallel builds

Open **Builds → Build history → Workflow steps**. The graph reads from left to right. Select a step to highlight its direct dependencies and the steps that depend on it. Each card shows the latest reported state and duration when available. Switch to **List** for full names, millisecond values and links to prerequisites. Both views use the same worker snapshots. The graph shows ordering constraints, not a timeline. A host build or a workflow without step snapshots shows only its build log.

![Example of a failed check blocking a packaging step in the workflow graph](docs/workflow-graph.png)

Set `version: 2` to use dependencies inside a repository workflow. In the [working example](examples/ci/dag), two checks can start as soon as the output directory exists. Packaging waits for both. To run it, register `examples/ci/dag` as the module and preload `python:3.13-slim`.

```mermaid
flowchart LR
    prepare --> unit
    prepare --> format
    unit --> publish
    format --> publish
```

```yaml
version: 2
image: python:3.13-slim
steps:
  - id: prepare
    run: mkdir results
  - id: unit
    name: Test arithmetic
    needs: [prepare]
    run: python check.py unit
  - id: format
    name: Test formatting
    needs: [prepare]
    run: python check.py format
  - id: publish
    name: Package results
    needs: [unit, format]
    run: cat results/unit.txt results/format.txt > report.txt
artifact: report.txt
```

Each step needs a unique `id`. Steps without `needs` are eligible immediately, regardless of their position in the file. Unknown dependencies, repeated IDs and cycles are rejected before the container starts.

- Up to two steps share a container and its resource budget. Use distinct output paths for parallel writes. The image must also include `sleep` for the container lifetime limit.
- A failure skips dependent steps. Independent branches can finish, and the failed build publishes no artifact.
- The Builds tab shows dependencies, status and elapsed time per step. Select a dependency to jump to its row. The log prefixes each step’s output with its ID.

## Project secrets

Admins can add or rotate a value under **Administration → Project permissions → Build secrets** for a registered Docker project. Only names and update times are returned. A version 2 step requests environment variables by name. For example, a Python test can read a fixture signing key from `os.environ["FK_TEST_KEY"]`.

```yaml
version: 2
image: python:3.13-slim
steps:
  - id: verify
    secrets: [FK_TEST_KEY]
    run: python -m unittest
```

- Use up to 16 distinct names per workflow, matching `FK_[A-Z][A-Z0-9_]{0,47}`. Values must be 8–4096 printable ASCII characters on a single line.
- The server verifies the live worker lease and fetches all requested names before the container starts. Missing values fail the build. Each step receives only the names it declares. Rotation or removal affects future lookups.
- **Trust boundary** — Anyone who can change the workflow can request project secrets. Steps share the same container and workspace. The worker masks log lines containing literal values and rejects artifacts containing those bytes. Encoding, compression and other transformations can bypass these checks. Use reviewed code and trusted images only.
- **Recovery** — AES-256-GCM binds each value to its name and source configuration. Keep the original master key separate from database backups. Local development generates `.data/master-key` unless `FLOWKERNEL_MASTER_KEY` is supplied. ARM64 setup creates `MASTER_KEY` in the private `.env`. Changing the origin, branch, module or image requires re-entering the project’s values.

## Build retention

**Automatic cleanup starts off.** In the admin console, select a project under **Administration → Project permissions**, then open **File retention**. Set log and artifact lifetimes separately. A value of zero keeps that file type indefinitely. The suggested settings are 30 days for logs, 14 for artifacts and five recent runs protected independently for each type.

1. Preview the affected run IDs, file types and estimated bytes. Changing the settings clears the preview.
2. Save the policy. Enable hourly cleanup only if future matching outputs should expire automatically.
3. To clean up once, preview the saved policy and confirm **Clean up now**. Each pass handles at most 100 runs per project. A stale preview returns HTTP 409.

The server preserves build history, step snapshots and SHA-256 metadata. Expired logs and downloads return HTTP 410. The audit log records expiry decisions and deletion results. A pending deletion can be retried even if the policy later changes. Git caches, database history and existing backups have separate lifecycles and are not pruned.

## GitHub automation

FlowKernel can build selected pushes and same-repository pull requests. Each project gets its own signed webhook. A delivery goes to PostgreSQL before any Git network calls. The worker builds the exact branch head after the controller checks its SHA. If the branch has moved, the delivery is marked stale.

```mermaid
flowchart LR
    GitHub -->|Signed push or PR| Inbox[(Delivery inbox)]
    Inbox --> Pin{Head matches?}
    Pin -->|No| Skip[Record stale event]
    Pin -->|Yes| Queue[Queue build]
    Queue --> Worker[Go worker]
    Worker --> Results[Controller]
    Results -->|Commit status| GitHub
    Results --> Artifact[Verified output]
    Artifact -->|Eligible builds| Approval{Admin approval}
    Approval -->|Approved| Publish[Replace file]
    Publish --> Health{Health check}
    Health -->|Pass| Live[Keep release]
    Health -->|Fail| Restore[Restore previous version]
```

1. Register the actual GitHub project as a [repository](#add-a-repository). Use a Docker image for pull requests. Create a private JSON file outside the checkout and set `FLOWKERNEL_GITHUB_HOOKS` to its absolute path. The sample below uses placeholders. Replace them locally and restrict the file to the controller account.
2. Restart the server. Forward only `POST /api/github/<source>` through your HTTPS ingress. Keep the console and worker ports private. Preserve request bytes and GitHub headers.
3. In the corresponding GitHub repository, add a [webhook](https://docs.github.com/en/webhooks/using-webhooks/creating-webhooks) with content type `application/json`, the same secret, and the push and pull request events. Give each project a different random secret of at least 32 characters.
4. Under **Builds → GitHub events**, inspect the last 30 accepted deliveries and open the linked runs. A 202 acknowledges durable receipt. It does not imply a successful build.

```json
[
  {
    "source": "node",
    "repository": "example/team-site",
    "push": ["main", "release/*"],
    "pullRequestBases": ["main"],
    "trustedHeads": ["team/*"],
    "cancelPrevious": true,
    "secret": "<replace with a unique random webhook secret>",
    "statusToken": "<replace with a repository-scoped status token>"
  }
]
```

- **Branches** — Exact names and trailing `/*` prefixes are supported. Omitted lists match nothing. Pushes use `push`. Pull requests must match both `pullRequestBases` and `trustedHeads`. Drafts and forks are ignored. Only trust branches whose writers can run code on this build infrastructure. A prefix alone does not enforce review.
- **Isolation** — PR builds use the head commit, never receive project secrets and cannot be promoted. Only the registered branch can resolve project secrets. Restrict push rules separately. The built-in project only resolves local main.
- **Remote pools** — Add `"platform": "linux/arm64"` to a hook entry to route matching pushes and PRs to an authorized [worker pool](docs/remote-workers.md). Omit it to keep local execution. Add `"retryLostLease": true` only for workflows safe to repeat. The controller rejects missing pool grants and retry without a platform at startup. Delivery status follows the replacement.
- **Cancellation** — Enable `cancelPrevious` to cancel queued or running webhook builds for older SHAs on that project and branch. Manual runs and other branches stay independent. Running workers stop when renewal is rejected.
- **Commit status** — Use a dedicated token with [Commit statuses write permission](https://docs.github.com/en/rest/commits/statuses#create-a-commit-status). Omit `statusToken` to disable reporting. The context is `FlowKernel/<source>`. GitHub Enterprise Server installations can set `api` to a trusted HTTPS REST API base such as `https://git.example.org/api/v3`. The clone token is separate.
- **Limits** — Each request is limited to 2 MiB. A repeated delivery ID or identical body returns the original receipt. An ID reused with a different body returns 409. Check the [API reference](docs/requirements.md#github-events) for failure states.

## Deploy an artifact

The controller can atomically publish a single verified file to a configured path on its host. This works for static assets and services that watch a file. The controller never executes the file or accepts deployment commands from a workflow.

1. Create a dedicated, writable directory owned by the controller. Start with an absent destination file. Point `FLOWKERNEL_DEPLOY_TARGETS` to a local JSON file such as the example below and restart the server.
2. In **Builds**, select a successful run with an unexpired artifact and request an environment. A project operator can request a deployment. An admin reviews the commit and digest and approves or rejects it. Production requires a different approver.
3. Check **Deployment history** for the result and previous release ID. If recovery fails, repair the health endpoint or restore the previous bytes and retry rollback before requesting another release.

```json
[
  {"source":"node","environment":"development","file":"/srv/dev/index.html","health":"http://127.0.0.1:8081/health"},
  {"source":"node","environment":"staging","file":"/srv/stage/index.html","health":"http://127.0.0.1:8082/health"},
  {"source":"node","environment":"production","file":"/srv/prod/index.html","health":"https://app.example.org/health"}
]
```

Use absolute paths on a filesystem supporting atomic replacement. Keep these directories exclusive to FlowKernel and prevent public access to temporary `.flowkernel-*` files. Only the controller should have write access. Ensure the serving process can read the published file. Health checks require HTTP 2xx within five seconds, without redirects. Return the served digest in `X-FlowKernel-SHA256` to detect stale content. A failed first release is removed. Later failures restore and check the previous file. See [recovery](docs/recovery.md#deployment-state).

## Try a pipeline

The console also has a separate DAG editor for built-in jobs. What happens when two jobs depend on the same step? Paste this into **Pipelines**, select **Validate** to preview the graph, then **Run**.

```yaml
name: System check
steps:
  prepare:
    job: success
  inspect:
    job: inventory
    needs: [prepare]
  verify:
    job: success
    needs: [prepare]
  finish:
    job: success
    needs: [inspect, verify]
```

```mermaid
flowchart LR
    prepare --> inspect
    prepare --> verify
    inspect --> finish
    verify --> finish
    classDef boundary fill:#103044,stroke:#57d9b6,color:#effffa
    classDef task fill:#192949,stroke:#9cb6ff,color:#f0f5ff
    class prepare,finish boundary
    class inspect,verify task
```

After `prepare` succeeds, two workers can run `inspect` and `verify` in parallel. The controller releases `finish` only when both succeed.

Now try [the retry example](examples/retry.yaml). The `timeoutB` step times out twice. Its dependents, `publish` and `notify`, are skipped while the independent `separate` step can still finish. Open the run to inspect each attempt and its assigned worker.

## Architecture

The Spring Boot controller owns scheduling and run history. Two Go processes execute jobs. PostgreSQL keeps the queue and the results, while build logs and binaries live on disk.

```mermaid
flowchart TB
    UI["React + TypeScript console"] <-->|HTTP / live logs via SSE| API["Spring Boot controller · Java 25"]
    API <-->|Queue, leases and history| DB[(PostgreSQL 17)]
    API <-->|gRPC / Protobuf| W["Go workers · alpha and beta"]
    API -->|Pinned snapshot via SSH or mTLS| Remote["Remote Go worker"]
    Remote -->|Logs, step results and artifact chunks| API
    API -->|Fetch selected branch| R["Trusted Git repositories"]
    API -->|Pin commit| G["Git cache"]
    W -->|Read pinned source| G
    W -->|Send project snapshot| C["Fresh Docker container"]
    C -->|Stream logs and output| W
    W -->|Write logs and artifacts| F["Build directory"]
    API -->|Serve downloads| F
    P["Prometheus"] -->|Scrape metrics| API
    D["Grafana"] -->|Query| P
    style API fill:#103044,stroke:#57d9b6,stroke-width:2px,color:#effffa
    style W fill:#192949,stroke:#9cb6ff,stroke-width:2px,color:#f0f5ff
```

| Design question | Implementation |
| --- | --- |
| What keeps workers from claiming the same queued job? | [RunQueue](server/src/main/java/dev/flowkernel/RunQueue.java) claims an eligible row with `FOR UPDATE SKIP LOCKED`, ordered by priority and ID. |
| What if a worker disappears? | Workers renew time-limited leases. The [local supervisor](server/src/main/java/dev/flowkernel/LocalWorkers.java) restarts exited processes so future jobs can run. |
| What if the branch changes during a build? | The [controller](server/src/main/java/dev/flowkernel/Builds.java) records the revision at submission. The [worker](worker/build.go) extracts the configured directory from that commit with `git archive`. |
| How do scheduled jobs work? | [Cron schedules](server/src/main/java/dev/flowkernel/Schedules.java) use the controller timezone. Operators can pause, resume and configure retries with exponential backoff. |

## Benchmark

### First demo build

In [one automated browser run](https://github.com/mytrashcan/FlowKernel/actions/runs/51328223633) on GitHub-hosted Ubuntu 24.04 AMD64, **Review source** through **Artifact verified** took **38.9 seconds**. The timer includes the Go tests, Linux ARM64 build, download and browser SHA-256 check. It excludes installation, sign-in and human review time. To reproduce, run `node frontend/verify-wizard.mjs` from the checkout root with frontend dependencies and Chrome installed against a fresh running demo. This submits real jobs.

### Remote artifact uploads

In the [v0.30.0 comparison](docs/releases/v0.30.0.md), two Linux AMD64 workers built eight 16 MiB artifacts per batch. Each trial alternated the previous and current worker on one controller. Times are medians of four batches per worker version, including queueing, execution and upload.

| Connection | Trial | Fixed 256 KiB | Adaptive up to 1 MiB | Time saved |
| --- | --- | ---: | ---: | ---: |
| Delayed relay | 1 | 26.35 s | 12.77 s | **51.6%** |
| Delayed relay | 2 | 24.27 s | 11.75 s | **51.6%** |
| Direct | 1 | 7.05 s | 6.64 s | 5.8% |
| Direct | 2 | 5.72 s | 5.58 s | 2.4% |

Both workers ran on the same host. The relay added 3 ms per stream chunk in each direction. The highest sampled RSS for one worker rose from 28.8 to 36.2 MiB. All 256 builds passed size and digest checks. [Method, limitations and raw results](docs/transfer-drill.md#paired-upload-results)

### Idle resources and warm demo build (v0.29.0)

| Fresh installation · two local slots | AMD64 | ARM64 |
| --- | ---: | ---: |
| FlowKernel v0.29.0 with PostgreSQL | 400.2 MiB | 380.7 MiB |
| Jenkins 2.580.3 with built-in executors | 371.1 MiB | 367.4 MiB |
| Woodpecker 3.21.0 with a local agent | 27.0 MiB | 27.0 MiB |

Median of three 10-second idle memory peaks per installation, including file cache. Each architecture used one native Ubuntu runner. The installations differ in storage and services. [Configurations, CPU usage and raw measurements](docs/demo-resources.md#idle-deployments)

In a separate v0.29.0 [warm demo build](docs/demo-resources.md#warm-demo-build), FlowKernel tested, built and verified the same Linux ARM64 worker in **4.42 s on AMD64** and **3.31 s on ARM64**. Each host ran the timed job once. These timings cover FlowKernel only.

### Worker polling latency

**How much time do workers spend waiting to notice new jobs?** After a burst of work, reducing the initial idle poll interval from 500 ms to 25 ms cut median batch time by **45.4%** in a local test. The interval doubles on each empty poll up to 500 ms.

| Two workers · 100 inventory jobs | Fixed polling | Adaptive polling |
| --- | ---: | ---: |
| Submission to final completion | 1,030.34 ms | 562.90 ms |
| First claim to final completion | 542.65 ms | 539.86 ms |

Most of the gain came before the first claim. More frequent polling can increase database traffic. These are medians of three runs on Windows x64 with 16 logical CPUs, local PostgreSQL and real Go processes. The experiment measures short inventory jobs only.

[Method and reproduction](docs/benchmarks/README.md) · [Fixed results](docs/benchmarks/fixed.csv) · [Adaptive results](docs/benchmarks/adaptive.csv)

## Operations

<details>
<summary><strong>Accounts and permissions</strong></summary>

| Role | Inspect runs and validate YAML | Run jobs and pipelines | Manage accounts and read audits |
| --- | :---: | :---: | :---: |
| Viewer | ✓ | | |
| Operator | ✓ | ✓ | |
| Admin | ✓ | ✓ | ✓ |

**Upgrade notice** — Existing non-admin accounts need explicit project grants. In the admin console, open **Administration → Project permissions**, select a repository and choose a permission for each user. Keep source IDs stable. Reusing an ID carries over its history and grants.

| Project grant | Read history, logs and artifacts | Submit and cancel builds |
|---|---|---|
| None (default) | No | No |
| Viewer | Yes | No |
| Operator | Yes | Yes, for account operators only |

Admins have full access to all projects. Built-in jobs and operational totals remain shared. Changing a grant or role, or disabling an account, invalidates outstanding sessions on the next request. Open log streams recheck the account roughly once a second. Downloads already in progress can finish. Editing the initial password file does not change an existing account.

</details>

<details>
<summary><strong>Monitoring, testing and shutdown</strong></summary>

- Run `./scripts/dev.ps1` to build and test without starting the console. Integration tests reset the isolated `flowkernel_test` schema.
- With the server running, launch `./scripts/prometheus.ps1` and `./scripts/grafana.ps1` in separate terminals. Open [Prometheus](http://127.0.0.1:9090) or [Grafana](http://127.0.0.1:3000/d/flowkernel-ops). Grafana uses `admin` and `.data/grafana-password.txt`.
- Run `./scripts/verify-monitoring.ps1` to check collection, four alert rules, six panels and fourteen queries. Alerts are evaluated locally.
- Stop each foreground service with Ctrl+C. PostgreSQL runs separately. Stop it with `./.tools/pg/bin/pg_ctl.exe stop -D .data/postgres -m fast`.

</details>

<details>
<summary><strong>Recovery and Linux ARM64 packaging</strong></summary>

After the first local run, execute `./scripts/pg-tools.ps1` followed by `node scripts/recovery.mjs verify`. The drill restores a backup into a temporary database, starts a separate server with dispatch disabled and checks authenticated access and artifact integrity.

Run `./scripts/package-arm64.ps1` from a clean `main` checkout to build the deployment archive. The package targets a single Linux ARM64 host with 2 CPUs and 12 GB RAM. Two workers built and tested the bundled Go project on an OCI Ampere A1. The package includes a [backup verifier](infra/arm64/DEPLOY.md#verify-a-backup) that restores PostgreSQL in isolation and checks retained artifacts against the restored records.

</details>

## Roadmap

Two OCI ARM64 hosts have completed local, named remote and automatic pool builds with matching worker artifacts. On GitHub, two workers on one Linux runner recovered from an interrupted upload and completed [repeated direct and delayed transfers](docs/transfer-drill.md#github-linux-delay-test).

The [ARM64 migration drill](docs/recovery.md#arm64-migration) moves a pending approval to a second runner, interrupts publication and checks both the queued build and the restored deployment after controller replacement. Operators can [verify installed bytes, separate approvals and rollback history](docs/internal-pilot.md#capture-and-replay-the-pilot-evidence) on their own installation.

| Milestone | Scope | How we’ll verify it |
| --- | --- | --- |
| **Worker reliability** | Extend the [interrupted upload drill](docs/remote-workers.md#interrupted-uploads) to sustained workloads on separate hosts. | Compare [1,000 verified transfers per topology](docs/transfer-drill.md#scheduled-1000-job-soak) over 24–72 hours with the same fixture and two workers. |
| **Disaster recovery** | Repeat the [ARM64 migration drill](docs/recovery.md#arm64-migration) on the target infrastructure. | Record downtime and [verify private Git, retained downloads and a new named-worker build](infra/arm64/DEPLOY.md#verify-a-planned-cutover). |
| **v1.0 target · Internal pilot** | Run the [internal pilot](docs/internal-pilot.md) with a trusted project and a disposable deployment target. | Have separate operators reproduce a deployment, a rollback and a backup restore from the published instructions. |

Korean documentation is planned as a separate translation once the English guides stabilize.

## Documentation

[Quick start](docs/quickstart.md) · [Remote workers](docs/remote-workers.md) · [API reference](docs/requirements.md) · [Architecture decisions](docs/architecture.md) · [Recovery](docs/recovery.md) · [ARM64 deployment](infra/arm64/DEPLOY.md)

## Community

[Report a bug or suggest a feature](https://github.com/mytrashcan/FlowKernel/issues/new/choose) · [Contribute](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Accessibility](ACCESSIBILITY.md)

For suspected vulnerabilities, follow the [security policy](SECURITY.md) and [report privately](https://github.com/mytrashcan/FlowKernel/security/advisories/new).

FlowKernel is licensed under the [Apache License 2.0](LICENSE).

---

<p align="center"><strong>Found FlowKernel useful?</strong> Star the project or <a href="https://github.com/mytrashcan/FlowKernel/issues">share feedback</a>.</p>
