# Remote workers

Use a separate trusted machine for a manual build. The controller keeps Git credentials, fetches the selected revision and sends a tar archive of the project directory. The worker needs no shared filesystem, Git clone or database credentials.

```mermaid
sequenceDiagram
    participant C as Controller
    participant W as Remote worker
    W->>C: Poll with token, name and platform
    C-->>W: Assignment and short-lived lease
    W->>C: Request pinned project snapshot
    C-->>W: Git archive
    W->>C: Heartbeats and log chunks
    W->>C: Final step states and artifact chunks
    W->>C: Complete with size and SHA-256
    C->>C: Verify bytes before recording success
```

## 1. Prepare a worker

Follow [worker preparation](build-cache.md#prepare-a-worker) on each host before starting the service. Use its OS account, cache paths and Docker context. Preparing the controller does not populate a remote machine. Use matching binaries to apply project deadlines to Docker containers.

Use controller and worker binaries from the same release or commit. Run the worker under a dedicated OS account. On a Linux worker with Go installed, build from the repository root.

```sh
(cd worker && go build -o ../flowkernel-worker .)
./flowkernel-worker inventory
umask 077
openssl rand -hex 32 > worker.token
tr -d '\n' < worker.token | sha256sum
```

The ARM64 package builds the bundled worker from the same pinned Git archive used by the controller. The worker tree specifies LF line endings so Git settings on Windows and Linux produce identical Go source bytes. Compare digests with matching Go versions, build flags and build hosts.

Keep the token on the worker. Copy only the hexadecimal digest to the controller. Use a unique random token per machine. Protect the token file, process environment and account home. Host Go tests execute with the worker account's privileges. Only allow trusted projects. For the built-in Go demo, keep the worker module cache populated and the Go toolchain on PATH. Docker workflows require a dedicated engine and preloaded images on that worker.

## 2. Configure the controller

Save a JSON array outside the checkout. Replace the placeholder with the 64 lowercase hex characters from the previous step. Use the platform from inventory and the exact IDs of approved repositories.

```json
[
  {
    "name": "arm-builder",
    "platform": "linux/arm64",
    "tokenSha256": "REPLACE_WITH_TOKEN_DIGEST",
    "sources": ["flowkernel"]
  }
]
```

Set `FLOWKERNEL_REMOTE_WORKERS` to the absolute file path before starting the controller. For example, in PowerShell on Windows, run the following commands.

```powershell
$env:FLOWKERNEL_REMOTE_WORKERS = 'C:\FlowKernel\workers.json'
./scripts/dev.ps1 -Run
```

Names must be unique and use 1–48 letters, digits, underscores or hyphens. The local names `alpha` and `beta` are reserved. The controller reads this file on startup. Drain work before changing names, tokens or source grants and restart the controller. Never reuse the local pool token. An unset path disables all remote targets.

For a separate listener and direct certificate-authenticated connections, see the [worker mTLS lab](worker-mtls.md). Keep the SSH setup below for the default transport.

### Prepare a registry change

The v0.29 worker binary can validate, list and edit a registry offline. Use the controller's administrative host. Copy only the token **digest** to that host. Keep the token on the worker. In this example `EDGE_SHA256` and `SECOND_SHA256` contain distinct 64-character lowercase digests.

```sh
umask 077
./flowkernel-worker registry add - initial.json arm-builder linux/arm64 "$EDGE_SHA256" ssh flowkernel
./flowkernel-worker registry add initial.json expanded.json second linux/arm64 "$SECOND_SHA256" mtls reports qa
./flowkernel-worker registry list expanded.json
./flowkernel-worker registry remove expanded.json reduced.json second
```

Use `-` only for the first registration. For subsequent changes, start with a copy of the active registry. Each add or remove writes a new file and refuses to overwrite an existing path. Listing shows worker names, platforms, transport modes and grants without token digests. A command does not modify a running controller.

1. Check the candidate file and compare it with the live registry. Keep a private rollback copy. For a new mTLS worker, [issue the certificate and prepare the pin](worker-mtls.md) against the candidate before activation.
2. Before retiring a worker, [drain it](#drain-a-worker), wait for the active lease to finish and resolve queued named jobs. Review hooks and automatic pools that could lose their last eligible worker. Stop the retired worker and remove its pins. Do not reuse a name for an unrelated host.
3. Drain active work before restarting the controller. Install the approved file with permissions readable by the controller. Remove the TLS listener configuration if no TLS workers remain. Disable the container gRPC overlay before installing an empty registry.
4. Reconnect the expected workers, resume any intentionally retained drained workers and run a trusted build. The historical database rows remain available. A registry removal takes effect on restart. For immediate certificate revocation, remove its active pin.

## 3. Connect over SSH

A directly hosted controller listens on loopback by default. For a containerized controller, first enable the [ARM64 Compose overlay](../infra/arm64/DEPLOY.md#remote-worker-overlay). On the worker, open an authenticated SSH connection to the controller host. Keep the tunnel open.

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:19797:127.0.0.1:9797 user@controller
```

In another terminal on the worker, run the agent.

```sh
FLOWKERNEL_GRPC=127.0.0.1:19797 FLOWKERNEL_TOKEN="$(cat worker.token)" ./flowkernel-worker serve arm-builder
```

The local gRPC transport uses plaintext inside the tunnel. Do not expose port 9797. The Compose overlay publishes gRPC only on host loopback. Inside the Compose network, other containers can reach the listener. Keep that network private.

## 4. Run and recover

Under **Builds**, choose the repository, select a worker or platform and click **Test & build**. The worker selector appears only for writable projects with configured targets. Check the worker's online status in the dashboard. A configured target can be offline.

| Selection | Who can claim the build? | If no eligible worker is idle |
| --- | --- | --- |
| Local pool | Local workers | Wait for a local slot |
| Named worker | Only that identity with the configured platform and project grant | Wait for that worker |
| Auto · linux/arm64 | The first idle, authorized remote worker polling from that platform | Wait for a matching worker |

Auto uses one concurrent slot per identity. Faster workers can claim more work as they finish. There is no CPU sampling or round-robin guarantee. To create a pool, register multiple distinct workers with the same platform and overlapping source grants.

**Retry once on disconnect** is optional for Auto builds. Enable it only if repeating the workflow is safe. A worker can finish an external operation before the controller notices a lost connection. An expired lease creates a separate run with the same commit, source, module, branch, image and platform. The interrupted run links to its replacement. For the first second after the replacement is queued, the original worker yields that run if another authorized worker on the same platform has checked in within two seconds, is idle and is accepting work. The original worker can still claim other eligible jobs. If no such peer is available, or the second passes, the original worker can reclaim the replacement. Failed tests, timeouts and cancellations never trigger this retry.

- Workers reconnect when the tunnel returns. A transient transport error can retry a snapshot or file chunk up to twice. An identical last chunk is acknowledged without appending duplicate bytes.
- After assignment a worker renews an eight-second lease. An expired run becomes `INTERRUPTED`. With the default settings, check for side effects before submitting a new build.
- The controller streams a Git archive of at most 40 MiB. The worker checks the 32 MiB extracted file limit. The project deadline (180 seconds by default) includes transfers.
- Logs arrive during execution. Docker step details arrive at completion. Artifacts are limited to 64 MiB. The controller rejects out-of-order writes and verifies size and digest before a successful download is available.
- The host platform describes the worker. The built-in Go builder still targets Linux ARM64. GitHub deliveries use the local pool unless their controller hook specifies a platform. Schedules and submissions without a target stay local.

## Reproduce the integration test

After building, run `node scripts/verify-sources.mjs` with the [local prerequisites](../README.md#add-a-repository). The fixture launches a separate worker process using mTLS over loopback without controller paths. It checks unauthorized peers, rotates and revokes pins on a live channel, verifies a build and download and later reverts to the original loopback transport. The test then submits a platform build while the worker is offline, reconnects it and checks the artifact digest. Linux CI also routes a Docker DAG through the pool. This automated test uses one host.

## Two-host validation

On 13 December 2026, a Windows AMD64 controller sent the Go `reports` fixture to a Linux ARM64 worker on an OCI Ampere A1. The temporary container used the v0.18.0 worker, Go 1.27.5, one CPU and 1.5 GB of memory. It had no external network interface. A test relay carried gRPC over SSH standard input and output. The operating instructions above use SSH port forwarding instead.

The controller received a 1,867,561-byte ARM64 executable. Its SHA-256 matched the worker report and the local fixture build. During a second run the relay was disconnected after assignment. The controller marked the run `INTERRUPTED` and returned HTTP 404 for the artifact.

To repeat the failure check with the tunnel above, start a long-running trusted build, close the SSH session after the run enters `RUNNING`, wait for lease recovery and check the run history and artifact endpoint. Reconnect the worker and submit a fresh build. This drill checks interruption handling. It does not test automatic failover.

## Artifact upload sizes

The worker starts each artifact at 256 KiB per request. A supporting controller can acknowledge a larger limit. On a responsive connection a 16 MiB artifact can then take 17 requests instead of 64. Slow acknowledgements reduce the size of subsequent requests. No configuration change is needed. During a rolling upgrade, older peers keep the 256 KiB behavior. See [the protocol decision](architecture.md#adr-025--negotiate-artifact-upload-size) for retry rules and memory costs, and the [paired results](transfer-drill.md#paired-upload-results) for timing and worker RSS.

## Interrupted uploads

The controller rechecks upload markers every ten seconds. A failed cleanup retains its marker for another pass without delaying other runs. Only terminal attempts without an accepted digest lose their partial artifact. Logs remain available under the normal retention policy.

The Docker builds workflow launches a separate worker process behind a loopback TCP relay. It drops the connection during a 16 MiB artifact transfer, checks that the first run is interrupted and its artifact inaccessible, and waits for a single replacement. Two authorized worker processes connect with seven more builds queued. The drill requires overlapping runs and at least one completed build on each worker. The exact split depends on timing. The drill checks all eight downloads against an independently computed digest and confirms that the original partial file and marker disappear. This exercises the real gRPC and storage paths on a single runner. It does not establish behavior across two physical hosts or prolonged production load.

After recovery, Linux CI runs the same workload directly and through [delayed loopback connections](transfer-drill.md#github-linux-delay-test). The [transfer drill](transfer-drill.md) explains how to reproduce the workload with a dedicated project, measure the same revision on separate machines and compare the reports.

## Check pool availability

In **Builds**, choose the project and an automatic platform in **Worker**. The panel lists eligible workers, including disconnected ones. Online means a recent heartbeat. A worker can still be busy with another project. When all eligible workers are offline, queued builds wait for a matching connection.

Queued, running and finished counts cover automatic assignments for this platform within the latest 50 project builds. A failed or interrupted attempt counts as finished. Named assignments and other projects are excluded. Use build history to inspect individual outcomes.

## Drain a worker

An admin can open **Operations → Worker maintenance** and select **Drain**. The controller stops assigning new work to that worker. An existing run keeps its lease and can upload its artifact. Other eligible workers can still claim automatic assignments. Named builds wait for their target. Draining all eligible workers leaves matching builds queued.

Wait until the worker is online and idle before stopping its process. An offline worker may still have an outstanding lease. Check the run history before retrying anything. Replace the certificate, token or host as needed, reconnect the same registered worker and select **Resume** after checking its platform and heartbeat. Draining persists across reconnects and controller restarts. A restored database also preserves this setting.

The panel shows the latest self-reported Go heap, goroutine count and GOMAXPROCS (the maximum number of CPUs executing Go code concurrently). These describe the agent process. They cannot measure container memory, host CPU utilization or the resource needs of a pending job. Older workers and offline workers show no live sample. Resource fields are visible to administrators only.

## Worker environment checks

In **Builds**, choose a project and target. The checklist considers online workers accepting jobs and matches remote targets by grant and platform. An administrator can see whether Go is on PATH, Docker responds within two seconds and a cache path is configured. Workers sample at startup and every minute and report on the next poll. Busy workers may show older results. Offline workers, older agents and accounts without administrator access have unknown readings.

These checks do not test image availability, cache contents or write permissions. Verify the image and [offline dependencies](offline-dependencies.md) on each candidate host. A failed build may show a suggestion based on the final status and log text. Confirm the error in the step log before making changes.
