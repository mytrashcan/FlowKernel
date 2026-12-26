# Repeated artifact transfers

Run this drill on an isolated installation with two authorized Docker workers. It creates real builds, consumes disk and uses normal retention. The default is 24 builds per topology (384 MiB stored and downloaded). Allow space for both runs, logs, workspaces and images. An aborted drill leaves accepted jobs in the queue or history. Inspect them in Builds before repeating the drill.

## Prepare a controlled workload

1. Use the same controller, worker versions, Linux architecture, Docker image digest and transport in both trials. Record CPU, RAM, network, storage, image ID and process placement. Keep other jobs away from the pool.
2. Create a disposable Git repository containing only [the transfer fixture](../scripts/fixtures/transfer.yml) as `.flowkernel.yml` at its root. Commit it once. Record the full commit ID. Use that same repository and commit for both trials.
3. [Register the project](../README.md#add-a-repository) as `transfer-test` using `python:3.13-slim`. Preload this image on both workers. Use a dedicated operator with build and download access to this project. Disable unrelated hooks, schedules and notifications for the test.
4. Grant exactly two [workers](remote-workers.md) on the selected platform access to the project. Use separate tokens and [mTLS identities](worker-mtls.md). For the baseline run both processes on the controller host. Confirm both are online and accepting work. The client checks the configured pool before each batch. It cannot verify physical placement.

## Measure both topologies

From this checkout on the controller host, use Bash and Node.js 22 or later. The client only contacts the loopback console. Set `FLOWKERNEL_PORT` if your HTTP port differs from 8787. Change the example platform and names to match your registry.

```bash
read -rp 'Fixture commit: ' revision
read -rp 'Test operator: ' FK_USER
export FK_USER
measure_transfers() (
  read -rsp 'Test password: ' FK_PASSWORD
  export FK_PASSWORD
  node scripts/run-transfers.mjs transfer-test "$revision" linux/arm64 east west 3
)
measure_transfers > baseline.json
```

Wait for successful exit. Stop the two baseline processes. Start one worker on each of two separate machines, keeping the same platform and pool size. Use unique credentials for the new hosts and retire the previous identities. If names change, update the command accordingly. Verify both workers are connected before continuing.

```bash
measure_transfers > separate.json &&
  node scripts/compare-transfers.mjs baseline.json separate.json
```

The last argument sets the batch count (1–20, default 3). Each batch queues eight builds with retries disabled. The fixture sleeps one second and writes 16 MiB of zeros. Both workers must complete work in every batch. Each run must succeed on the requested revision and report the expected SHA-256. The client independently counts and hashes each streamed download. It stops on a mismatch, an HTTP error or a build batch exceeding the 180-second polling budget. Individual HTTP requests have a 60-second timeout.

## Interpret the reports

- `buildMs` spans the first submission through observation of the last success, including queueing, snapshot delivery, execution, upload and polling. The polling interval is 250 ms.
- `downloadMs` covers eight sequential downloads from the controller and local verification. This is a separate client-side measurement.
- The comparison reports median batch times and candidate minus baseline in milliseconds. Positive deltas mean more time. Only compare matching revisions, platforms, payloads and batch counts. Record the raw reports alongside the environment notes.

These are short, repeated end-to-end measurements with a compressible payload. They do not estimate network bandwidth or establish long-term availability. The [Docker workflow](../.github/workflows/docker.yml) logs a `TRANSFER_BASELINE` JSON record after the [interruption drill](remote-workers.md#interrupted-uploads). Its temporary repository has a run-specific revision. Use your own paired trials for physical-host comparisons.

## GitHub Linux delay test

The [Docker builds workflow](../.github/workflows/docker.yml) first cuts a connection during an upload and verifies recovery. It then exercises two worker processes on the same Ubuntu runner with the same Git revision in both phases. On pushes it runs three batches per phase. A manual run extends this to eight batches per phase, or 128 successful builds with 2 GiB of verified downloads across the pair, excluding the earlier interruption test. The backup and restore check follows both phases.

```sh
gh workflow run docker.yml --ref "$(git branch --show-current)"
gh run list --workflow docker.yml --event workflow_dispatch --limit 1
# After completion, replace RUN_ID with the selected run.
gh run view RUN_ID --log | grep -E 'TRANSFER_(BASELINE|DELAYED|COMPARISON) '
```

The direct phase uses the two processes that completed the interruption drill. The second phase restarts those workers through separate loopback TCP relays. In each phase `satellite` connects using mTLS and `wing` uses the local listener. Each relay waits 3 ms before forwarding each stream chunk in each direction, serially per direction with backpressure. This adds both delay and a throughput constraint. It does not model a fixed 6 ms network round trip. The controller and download client communicate directly throughout.

Each phase logs the following fields in addition to the batch results.

| Field | What it measures |
| --- | --- |
| `usage.startKiB`, `peakKiB`, `endKiB` | Linux process RSS in KiB for the controller, satellite and wing in that order. The sampler reads `/proc/<pid>/status` at the boundaries and approximately once per second. Peaks are independent and can miss short spikes. |
| `usage.storageGrowthBytes` | Change in apparent size of the controller build directory from GNU `du -sb`, including retained artifacts, logs and directory entries. |
| `usage.elapsedMs` | Duration of the client session including login and verification. |
| `upstreamBytes` | Bytes read from each worker by the delayed relays, including protocol traffic. |

RSS excludes the database, relay process and build containers. The controller stays warm while the workers restart between phases. Direct always runs first. These samples can reveal regressions worth investigating, but cannot isolate the effect of latency, rule out memory leaks or establish behavior across physical hosts.

## Compare worker revisions

Run the Docker builds workflow on the branch containing the change. This mode replaces the standard direct and delayed phases. It retains the interruption test, download checks and restore drill.

```sh
gh workflow run docker.yml --ref "$(git branch --show-current)" -f compare_uploads=true
gh run list --workflow docker.yml --event workflow_dispatch --limit 2
gh run view RUN_ID --log | grep -E '(TRANSFER|UPLOAD)_(DIRECT|DELAYED)'
```

The workflow builds the fixed-size worker from [78e5405](https://github.com/mytrashcan/FlowKernel/commit/78e5405106aefc5e0cfc0ed8a35900b3dce32ca6) and the candidate with the same Go toolchain. It runs both against the candidate controller and a single test repository on one Linux AMD64 runner. The old client ignores the new acknowledgement field. This isolates worker behavior and exercises rolling upgrade compatibility.

Within each connection mode the order is old, new, new, old. Both worker processes restart before each phase. Each phase has two batches of eight 16 MiB artifacts. Each variant therefore produces four batch times and 512 MiB of verified output per mode. The two modes together verify 2 GiB per workflow run. The controller remains warm. Compare paired medians within each workflow run because separate runners have different resources and fixture revisions.

The build interval includes queueing, source transfer, a one-second fixture sleep, file creation, upload and observation of success. Download timing includes independent size and SHA-256 verification. The test does not measure raw wire throughput. The delayed relay adds per-chunk backpressure on loopback. Results cannot predict a specific WAN or OCI latency.

## Paired upload results

Two GitHub Actions runs tested [9fc8f2d](https://github.com/mytrashcan/FlowKernel/commit/9fc8f2d41838065833e0fd6c8e60737e95e5dcb6) with the fixed-size and negotiated workers described above. Each cell is the median of four batches of eight jobs. Reduction is the difference in median completion time divided by the fixed-size median.

| Trial | Connection | Fixed 256 KiB (ms) | Negotiated (ms) | Reduction |
| --- | --- | ---: | ---: | ---: |
| [1](https://github.com/mytrashcan/FlowKernel/actions/runs/50962608544) | Direct | 7,049 | 6,643 | 5.8% |
| 1 | Delayed | 26,350.5 | 12,765.5 | 51.6% |
| [2](https://github.com/mytrashcan/FlowKernel/actions/runs/50962678000) | Direct | 5,720.5 | 5,581 | 2.4% |
| 2 | Delayed | 24,273 | 11,751.5 | 51.6% |

The delayed batches consistently benefited from fewer acknowledgement waits. Direct differences were small relative to the 250 ms polling interval, especially in trial 2. Download verification changed by at most 16 ms in either direction. Across all phases the highest sampled RSS for any single worker rose from 28.8 MiB to 36.2 MiB. Samples include runtime memory and are not a measure of the buffer alone.

All 256 paired builds passed size and digest checks (4 GiB total). Each run also recovered from a separate interrupted upload and verified 148 stored artifacts after restore. [Phase data, batch times and resource samples](benchmarks/upload-comparison.json)

## Consecutive 1,000-job ARM64 trial

Use the manual **Docker builds** workflow on a trusted branch with `arm64_endurance` enabled. Leave `compare_uploads` off. This uses a disposable GitHub-hosted Ubuntu 24.04 ARM64 runner with PostgreSQL, one controller and two worker processes. It does not contact an external FlowKernel installation. It requires at least 16,000 MiB of payload storage plus 3 GiB of free space after the fixture starts. The client checks this reserve against the remaining payloads before every batch and stops if space runs low.

```sh
gh workflow run docker.yml --ref "$(git branch --show-current)" -f arm64_endurance=true
# Use the run ID returned by the dispatch.
gh run view RUN_ID --log | grep -E 'ARM64_(BATCH|ENDURANCE) '
```

The workflow exercises an interrupted upload before measurement. The same two workers then complete 125 consecutive batches of eight builds. One uses mTLS and the other uses the local listener. Each build runs [the fixture](../scripts/fixtures/transfer.yml) in an offline Python container. Each batch must include both workers. The client checks the revision, run ID, build status and digest, then independently streams and verifies every 16 MiB download.

`ARM64_BATCH` records the IDs, worker split, build and download times, process memory and free bytes. `ARM64_ENDURANCE` reports the median build and download intervals independently, the nearest-rank p95 and maximum combined batch times, and total elapsed time. Memory values are Linux RSS in KiB for the controller, satellite and wing, sampled at the start and after each batch. These samples miss short peaks and exclude databases and build containers. Free space is measured across the filesystem.

This single-host trial measures consecutive batches. It does not cover a full day or establish cross-host latency. Its manual run is excluded from [release evidence](quickstart.md#release-automation) because it substitutes this workload for the standard Docker verification path.

### Single-runner result

[Run 51939795386](https://github.com/mytrashcan/FlowKernel/actions/runs/51939795386) used commit [0f0934b](https://github.com/mytrashcan/FlowKernel/commit/0f0934b3b6f171c3e08444b9db325226e3f48905) on one GitHub-hosted Ubuntu 24.04 ARM64 runner with PostgreSQL 17. The [125 batch records](benchmarks/arm64-transfers-51939795386.json) cover 1,000 distinct build IDs, 32 through 1031. Each worker completed four builds in every batch. The initial interruption drill and runner setup are outside the measurement.

| Measurement | Result |
| --- | ---: |
| Successful builds and verified downloads | 1,000 / 1,000 |
| Downloaded payload | 16,000 MiB |
| Total elapsed | 876.855 s |
| Median build interval per eight jobs | 6.545 s |
| Median download interval per eight jobs | 0.389 s |
| Median combined batch | 6.938 s |
| p95 combined batch | 7.253 s |
| Maximum combined batch | 9.142 s |

The combined median is computed from paired observations. It can differ from the sum of the individual medians. The result covers a single compressible payload and a single runner. Repeat the manual command above for a new sample.

## Scheduled 1,000-job soak

Use an isolated installation with the same fixture, revision, operator, loopback port and two-worker grants described above. Schedule **125 batches of eight jobs** per topology over 24 to 72 whole hours. Reserve at least 16,000 MiB for retained payloads per trial plus headroom for logs, snapshots, images, database growth and temporary files. Each trial also downloads 16,000 MiB. Check retention and any host quotas before starting. Keep the client running for the entire trial.

Run the first command on the baseline. After replacing the local workers with workers on separate hosts, run the second command with their registered names. Use the same controller and project. Supply FK_USER and FK_PASSWORD through the process environment. Do not put credentials in the command line or journal.

```sh
node scripts/soak-transfers.mjs run local.jsonl local 24 transfer-test "$REVISION" linux/arm64 alpha-west beta-east
node scripts/soak-transfers.mjs run remote.jsonl separate 24 transfer-test "$REVISION" linux/arm64 west east
node scripts/soak-transfers.mjs compare local.jsonl remote.jsonl
```

Each batch uses a fresh session. The client verifies the pool and revision, waits for success and streams each download through length and checksum checks. It syncs one JSON line after each complete batch. It refuses to overwrite a journal. A missed window, failed build or uncertain response stops the trial. Inspect the remaining queue before starting a new trial with a new file. Incomplete journals cannot establish a passing result.

Compare the job count, worker split and median, p95 and maximum elapsed time for each eight-job batch including downloads. Record host placement, CPU and memory observations separately. The schedule includes idle time between batches. The client cannot independently verify physical placement. The unit test simulates elapsed time and does not count as an infrastructure run.
