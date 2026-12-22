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
