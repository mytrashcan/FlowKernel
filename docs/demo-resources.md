# CI resource measurements · FlowKernel v0.29.0

These experiments answer two different questions. The first measures fresh deployments before any jobs. The second measures FlowKernel after warm-up, including the cost of building and checking an artifact.

## Idle deployments

On each native Ubuntu 24.04 runner we started one system at a time, in table order, with capacity for two local jobs. Woodpecker used the least memory in both runs. FlowKernel with PostgreSQL used 29.1 MiB more than a bare Jenkins controller on AMD64 and 13.3 MiB more on ARM64.

| Installation | AMD64 MiB | AMD64 CPU cores | ARM64 MiB | ARM64 CPU cores |
| --- | ---: | ---: | ---: | ---: |
| FlowKernel v0.29.0 + PostgreSQL 17.12 | 400.2 | 0.052 | 380.7 | 0.050 |
| Jenkins 2.580.3 LTS, JDK 21 | 371.1 | 0.002 | 367.4 | 0.001 |
| Woodpecker 3.21.0 server + agent | 27.0 | 0.002 | 27.0 | 0.002 |

**Reading the table.** After readiness checks and 20 seconds of settling, we recorded three consecutive 10-second windows per installation. Memory is the median of the three sampled peaks. CPU is the median of the three window means, where 1.0 represents one busy logical core. Each cell summarizes one installation on one machine. The windows share process and cache state.

- **FlowKernel** used the [quick-start configuration](../infra/quickstart/compose.yaml), including the console, two local workers and the database. App limits were 1.6 CPUs and 5 GiB, with a 2 GiB database limit.
- **Jenkins** used two built-in executors with the setup wizard disabled, no extra plugins and no network access. This isolated baseline excludes separate agents and production setup.
- **Woodpecker** used SQLite, an agent with two local slots and a private Docker network. Placeholder OAuth settings allowed startup without contacting a forge. The script checked agent registration and pinged both services.

Jenkins and Woodpecker had no explicit container resource limits. The installations differ in storage, isolation and enabled services. No jobs, plugins from a production installation, external forge traffic or build containers contributed to these values. They cannot predict build speed, production sizing or the cost of an equivalent pipeline.

[All 18 window summaries](benchmarks/idle-v0.29.0.json) · [Original run](https://github.com/mytrashcan/FlowKernel/actions/runs/50809281137) · [Sampler and pinned images](../scripts/compare-idle.py)

### Repeat the idle comparison

Run the [manual workflow](../.github/workflows/compare-idle.yml) in a checkout of your fork with GitHub Actions enabled and access to both native runner types. Use the GitHub CLI with workflow permissions.

```sh
gh workflow run compare-idle.yml --ref main
gh run list --workflow compare-idle.yml --limit 1
# Substitute the run ID after both jobs finish.
gh run view RUN_ID --log | grep -E ' (HOST|JENKINS|IDLE) '
```

The script requires disposable GitHub-hosted runners. It pulls images before sampling, tears each installation down before the next one and discards the test volumes. The original run used [this revision](https://github.com/mytrashcan/FlowKernel/tree/2be9e2e) of the script and Compose file.

## Warm demo build

In a separate [v0.29.0 release run](https://github.com/mytrashcan/FlowKernel/actions/runs/50565110337), each host produced the same 18,127,514-byte Linux ARM64 Go worker. Both artifacts had SHA-256 `e75bf57ff2b7eb9a36fc92f3c66939704d58d896f87f4df6c8cf9e5372a52570`. Each row is a single observation. The idle rows here include caches from earlier jobs.

| Ubuntu 24.04 runner | Interval | Seconds | Samples | Mean CPU cores | Highest sampled memory (MiB) |
| --- | --- | ---: | ---: | ---: | ---: |
| AMD64 | Idle | 10.05 | 101 | 0.047 | 632.6 |
| AMD64 | Build and verify | 4.42 | 45 | 0.788 | 757.2 |
| ARM64 | Idle | 10.05 | 101 | 0.039 | 413.3 |
| ARM64 | Build and verify | 3.31 | 34 | 0.612 | 523.2 |

Both hosts reported four logical CPUs and kernel `7.0.0-1020-azure`. The Compose app has a 1.6 CPU and 5 GiB memory limit. PostgreSQL has a 2 GiB memory limit. The table sums the two containers, including two local workers in the app. The Go tests and cross-platform build produce a Linux ARM64 worker on either host.

### Repeat the warm build

Use a complete Git checkout on a Linux Docker host with cgroup v2, Python 3 and Docker Compose v2. Use a fresh demo project with default settings, without other jobs. The verification scripts submit real builds and retain the results.

```sh
git clone --branch v0.29.0 https://github.com/mytrashcan/FlowKernel.git
cd FlowKernel
sh quickstart.sh
# On AMD64 the CI runner also exercises the browser first (requires Chrome and npm).
if [ "$(uname -m)" = x86_64 ]; then
  npm ci --prefix frontend --ignore-scripts --no-audit --no-fund
  node frontend/verify-wizard.mjs
fi
python3 scripts/verify-quickstart.py
python3 scripts/profile-demo.py
sh quickstart.sh stop
```

[The profiler](../scripts/profile-demo.py) observes ten seconds without a submitted job, then starts a fresh verification process. The second interval includes login, queueing, testing, compilation, polling, download, digest verification and logout. The client runs outside the two measured containers.

## Counters shared by both experiments

Both experiments used four logical CPUs per host and kernel `7.0.0-1020-azure`. Every 100 ms the sampler reads the deployment’s container cgroups. Mean CPU is the change in summed `cpu.stat` usage divided by wall time. Memory is the largest sampled sum of `memory.current`, including charged file cache. Short spikes can fall between samples. The two runners have different warm-up histories. These numbers do not establish a speed ranking or a minimum RAM requirement.
