# Worker polling after a burst of short jobs

With two workers on Windows x64, adaptive polling reduced median time from submission to final completion by **45.4%**. Time after the first claim changed by less than 3 ms. Most of the improvement came from noticing the new batch sooner.

| Polling | Workers | Full batch (ms) | After first claim (ms) | Queue P95 (ms) | Execution P95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Fixed | 1 | 1,506.96 | 1,035.68 | 1,444.62 | 9 |
| Fixed | 2 | 1,030.34 | 542.65 | 998.17 | 9 |
| Adaptive | 1 | 999.97 | 986.44 | 942.34 | 8 |
| Adaptive | 2 | 562.90 | 539.86 | 530.69 | 9 |

Each cell is the median of three trials. P95 columns report the median of three per-trial percentiles. All 1,200 measured jobs succeeded. See the raw [fixed](fixed.csv) and [adaptive](adaptive.csv) results for per-worker counts and individual trials.

## Method

- On December 12, 2026, one Windows x64 development machine ran Java 25, Spring Boot 4.2, Go 1.27.5 and PostgreSQL 17.12 with 16 logical CPUs and real Go processes over loopback gRPC.
- Each trial started a fresh gRPC server and workers. After 20 warm-up jobs in the isolated `flowkernel_benchmark` schema, the test cleared run history and inserted 100 `inventory` jobs in one SQL statement.
- Trials alternated one and two workers for three rounds. Timing excluded warm-up, HTTP requests and UI refreshes.
- Both workers initially wait 500 ms on an empty queue. Fixed polling keeps that interval. Adaptive polling starts at 25 ms after finishing a job and doubles on each empty poll up to 500 ms.

More frequent polling can increase database load. This workload does not measure long idle periods, actual build throughput or OCI ARM64 performance.

## Reproduce

Run the commands in order at the repository root. Both use the current server. The baseline worker comes from local commit `2240fe0`. Copy each CSV before the next run overwrites it.

~~~powershell
./scripts/benchmark.ps1 -Baseline
Copy-Item server/target/worker-benchmark.csv .tools/fixed.csv
./scripts/benchmark.ps1
Copy-Item server/target/worker-benchmark.csv .tools/adaptive.csv
~~~

[WorkerBenchmarkTest](../../server/src/test/java/dev/flowkernel/WorkerBenchmarkTest.java) runs only when explicitly enabled. Normal builds skip it.
