![FlowKernel — A self-hosted CI server. Follow a commit from main through a job queue and worker to a Linux ARM64 executable.](docs/build-flow.svg)

<p align="center">
  <strong>Run a CI server on one machine and watch it build its own Go worker.</strong><br>
  Queue a commit, follow live test logs, then download a Linux ARM64 binary with a SHA-256 checksum.
</p>

<p align="center">
  <a href="#run-locally"><strong>Quick start</strong></a> &nbsp; · &nbsp;
  <a href="#try-a-pipeline">Pipeline example</a> &nbsp; · &nbsp;
  <a href="#architecture">Architecture</a> &nbsp; · &nbsp;
  <a href="#benchmark">Benchmark</a> &nbsp; · &nbsp;
  <a href="#operations">Operations</a>
</p>

## Inside a build

If you’ve used GitHub Actions, the workflow will feel familiar. Select **Test & build** and FlowKernel pins the current commit on local `main`. A Go worker picks up the job, runs `go test`, then cross-compiles the executable if the tests pass.

![Build 31 in the Korean console, with the selected commit, passing Go tests, Linux ARM64 target, checksum and download button](docs/build-console.png)

*Run #31 · [Commit `2458c70`](https://github.com/mytrashcan/FlowKernel/commit/2458c700f29a0df7ffa31fcdd0c002e3ea02e307) · Local Windows x64 build targeting Linux ARM64*

| Build | Orchestrate | Inspect |
| --- | --- | --- |
| Test the [Go worker](worker) at a pinned revision. | Connect built-in jobs with [YAML dependencies](examples/parallel.yaml), schedules and retries. | Follow streamed logs, check artifact hashes and trace each attempt back to its worker. |

**Scope** · FlowKernel v0.9 builds this repository’s worker. Its YAML format is specific to FlowKernel. GitHub Actions workflows, arbitrary shell steps and untrusted pull requests are unsupported.

## Run locally

On **Windows x64**, install Git, PowerShell 7, Node.js 22.12+ and npm. Make sure `curl.exe` and `tar.exe` are on your PATH.

```powershell
git clone https://github.com/mytrashcan/FlowKernel.git
cd FlowKernel
./scripts/dev.ps1 -Run
```

The first run downloads and verifies the JDK, Maven, Go and PostgreSQL, builds the React console, runs the tests, then starts the server and two workers.

1. Open [localhost:8787](http://127.0.0.1:8787/) and sign in as `admin`. The initial password is in `.data/admin-password.txt`.
2. Open **Builds** (빌드) and select **Test & build** (테스트 및 빌드). The console shows the current local `main` commit.
3. Follow the live test output. If the tests pass, download `flowkernel-worker-linux-arm64-<run-id>` and compare its hash with the one shown in the console.

```powershell
$runId = 31  # Replace with the run number shown in the console
Get-FileHash "$HOME/Downloads/flowkernel-worker-linux-arm64-$runId" -Algorithm SHA256
```

Prefer a scripted check? With the server running, open a second terminal in the repository and run `node scripts/verify-ci.mjs`. It submits a real build and checks the Git revision, streamed log offsets, file size, SHA-256 and ARM64 ELF header.

> [!IMPORTANT]
> Only build trusted code. Go tests run with the worker’s host permissions. Keep the console on loopback and protect `.data/`, which contains plaintext local credentials, database files and build output.

## Try a pipeline

What happens when two jobs depend on the same step? Paste this into **Pipelines** (파이프라인), select **Validate** (검증) to preview the graph, then **Run** (실행).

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
    W -->|Read pinned source| G["Local Git repository"]
    W -->|Write logs and binaries| F["Build directory"]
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
| What if `main` changes during a build? | The [controller](server/src/main/java/dev/flowkernel/Builds.java) records the revision at submission. The [worker](worker/build.go) extracts that commit’s `worker/` tree with `git archive`. |
| How do scheduled jobs work? | [Cron schedules](server/src/main/java/dev/flowkernel/Schedules.java) use Asia/Seoul time. Operators can pause, resume and configure retries with exponential backoff. |

## Benchmark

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

| Role | Inspect runs and validate YAML | Run jobs, pipelines and builds | Manage accounts and read audits |
| --- | :---: | :---: | :---: |
| Viewer | ✓ | | |
| Operator | ✓ | ✓ | |
| Admin | ✓ | ✓ | ✓ |

Changing a role or disabling an account requires reauthentication on the next API request. An open log stream can continue until it ends. Editing the initial password file does not change an existing account.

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

Run `./scripts/package-arm64.ps1` from a clean `main` checkout to build the deployment archive. The package targets a single Linux ARM64 host with 2 CPUs and 12 GB RAM. Live deployment on OCI remains unverified.

</details>

**More documentation in Korean** · [API](docs/requirements.md) · [Design decisions](docs/architecture.md) · [Recovery](docs/recovery.md) · [ARM64 deployment](infra/arm64/DEPLOY.md)

---

<p align="center"><strong>Found FlowKernel useful?</strong> Star the project or <a href="https://github.com/mytrashcan/FlowKernel/issues">share feedback</a>.</p>
