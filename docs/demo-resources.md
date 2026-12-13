# What does the demo use?

These are single observations on fresh [GitHub Actions runners](https://github.com/mytrashcan/FlowKernel/actions/runs/49115893167) at [967102c](https://github.com/mytrashcan/FlowKernel/commit/967102c3788459166800b2904858da4f819bea6d). Use the script on your host before choosing machine sizes. Cold installation, image builds, monitoring services and external Docker workflows fall outside this measurement.

| Ubuntu 24.04 runner | Interval | Seconds | Samples | Mean CPU cores | Highest sampled memory (MiB) |
| --- | --- | ---: | ---: | ---: | ---: |
| AMD64 | Idle | 10.05 | 101 | 0.048 | 619.6 |
| AMD64 | Build and verify | 4.42 | 45 | 0.727 | 723.2 |
| ARM64 | Idle | 10.05 | 101 | 0.062 | 414.8 |
| ARM64 | Build and verify | 3.41 | 35 | 0.820 | 522.0 |

Both hosts reported four logical CPUs and kernel `7.0.0-1020-azure`. The Compose app has a 1.6 CPU and 5 GiB memory limit. PostgreSQL has a 2 GiB memory limit. The table sums the two containers, including two local workers in the app. The Go tests and cross-platform build produce a Linux ARM64 worker on either host.

## Reproduce

Use a complete Git checkout on a Linux Docker host with cgroup v2, Python 3 and Docker Compose v2. Use a fresh demo project with default settings, without other jobs. The verification scripts submit real builds and retain the results.

```sh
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

Every 100 ms the sampler reads both cgroups. Mean CPU is the change in summed `cpu.stat` usage divided by wall time. Memory is the largest sampled sum of `memory.current`, including charged file cache. Short spikes can fall between samples. The two runners have different warm-up histories. These numbers do not establish a speed ranking or a minimum RAM requirement.
