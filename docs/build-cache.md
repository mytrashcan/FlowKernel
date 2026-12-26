# Dependency caching

Enable this for trusted Docker builds that repeatedly prepare the same dependencies. Each worker needs a private, writable directory. Keep it outside build artifacts and backups, on a local filesystem with atomic rename. Never share it across controllers or reuse a project ID for an unrelated repository.

Before a first build that needs packages, see [offline preparation and diagnostics](offline-dependencies.md). Builds prefer an operator-prepared snapshot for the exact key. An automatic save cannot replace a prepared entry.

## Try it

1. Set `FLOWKERNEL_CACHE_DIR` to an absolute directory on the worker. For local workers set this on the controller process. For example, in the ARM64 Compose app environment set `FLOWKERNEL_CACHE_DIR: /var/lib/flowkernel/dependency-cache` and recreate only the app. The existing application volume persists the files. On a remote worker set the variable before starting the worker.
2. Add one top-level `cache` field to a version 1 or 2 workflow. Use an image with `sleep`, `tar` and the usual Docker workflow tools. For a small functional check on a preloaded Node image, use the example below.
3. Run the same commit twice on a worker with the same cache directory. In **Builds**, look for a miss and a save, then a hit and the restored marker. Add or edit a package lockfile and check for a miss. A separate project ID must start cold even on the same commit.

```yaml
version: 1
image: node:22-bookworm-slim
cache: npm
steps:
  - name: Check cache persistence
    run: |
      mkdir -p "$npm_config_cache"
      if test -f "$npm_config_cache/marker"; then echo restored; fi
      touch "$npm_config_cache/marker"
      node --test
```

This checks persistence. For real dependencies, ensure a cold run can succeed with networking disabled. For example, bake a trusted seed into the image and copy it to the selected directory on a miss before running the offline install. Cache settings redirect the paths below, so an image that only preloads the default directory may need to change. A worker without a configured directory uses the same paths for the duration of one build and logs that persistence is disabled. Workflows without a cache field keep their existing behavior.

| Value | Container settings | Inputs that invalidate a snapshot |
| --- | --- | --- |
| `npm` | `npm_config_cache=/tmp/fk-cache/npm` | package.json, package-lock.json, npm-shrinkwrap.json, .npmrc |
| `go` | `GOMODCACHE=/tmp/fk-cache/mod`, `GOCACHE=/tmp/fk-cache/build` | go.mod, go.sum, go.work, go.work.sum |
| `maven` | `MAVEN_OPTS=-Dmaven.repo.local=/tmp/fk-cache/repository` | pom.xml, maven.config, extensions.xml |
| `gradle` | `GRADLE_USER_HOME=/tmp/fk-cache/gradle` | *.gradle, *.gradle.kts, *.lockfile, *.toml, gradle.properties, gradle-wrapper.properties |
| `pip` | `PIP_NO_INDEX=1`, `PIP_FIND_LINKS=/tmp/fk-cache/wheels`, pip cache disabled | *.txt, *.in, requirements.lock, pyproject.toml, poetry.lock, uv.lock |
| `cargo` | `CARGO_HOME=/tmp/fk-cache/cargo` | Cargo.toml, Cargo.lock, config.toml |

The worker scans these names recursively inside the selected module. Keys also include the workflow, project ID, branch, module, registered image and resolved Docker image ID. Editing the workflow forces a new key. A hit is read-only from the worker's perspective. Each run gets its own writable copy. A successful cold workflow can publish a snapshot after artifact collection. Concurrent cold runs can replace each other's snapshot.

## Limits and trust

- Only enable caching where all writers to the branch are trusted. Later builds can execute files prepared by earlier ones. Never store credentials under `/tmp/fk-cache`. Workflows requesting step secrets cannot opt in.
- The Docker sandbox still uses its original network, memory and tmpfs limits. Cache content counts toward tmpfs usage. No host directory is mounted into a build. A damaged checksum or a key mismatch results in a miss.
- Automatic snapshots use 16 shared slots of up to 128 MiB of tar data each, plus headers and transient staging files. A key maps to one slot. A different key may evict that slot before it fills. Prepared entries have a [separate per-project limit](offline-dependencies.md#maintenance). Staging files older than one hour are reaped on subsequent saves. To clear all entries, stop the workers and replace the dedicated directory with an empty private one.
- Empty snapshots, links, special files, unsafe paths, over 32,768 regular files and oversized snapshots skip publication. A save failure is logged. Steps must be able to start cold. The cache does not store build artifacts or restore a previous workspace.
- The console summarizes successful, cache-enabled runs among the latest 50 builds of the selected project. The cold and warm means include the entire reported build duration. Compare the same revision, image and worker with repeated runs before drawing performance conclusions. Transferring files can cost more than regenerating them.

## Reproduce the Docker check

On Linux with Docker and the repository Go toolchain, run `docker pull node:22-bookworm-slim`, then `cd worker` and `FLOWKERNEL_TEST_DOCKER=1 go test -count=1 -v -run '^TestDockerCache$' .`. The test records wall time for each run, checks the npm cache path, and downloads a cold or warm marker as the artifact. The Docker CI job also exercises repeated submissions through the controller and checks the reported cache outcome.

## Sample measurements

[Docker CI at c3617e8](https://github.com/mytrashcan/FlowKernel/actions/runs/50467328990) ran on GitHub-hosted Ubuntu Linux AMD64. Each offline container had one CPU and 1,536 MiB of memory. These are individual observations on small fixtures.

| Workload | Cold | Warm |
| --- | ---: | ---: |
| Go 1.27.5, build a program importing fmt and check its output | 7.924 s | 0.581 s, 0.591 s |
| Node 22, generated npm test script printing 42 through the controller | 0.602 s | 0.570 s |

The Go test times image inspection through container cleanup and checks that compiler invocations disappear from the warm trace. The Node test uses the worker-reported duration, including checkout. Do not compare absolute times between rows. For the Go check, pull `golang:1.27.5-bookworm` and run `FLOWKERNEL_TEST_DOCKER=1 go test -count=1 -v -run '^TestDockerGoCache$' .` from `worker`. To repeat both controller submissions, run the repository's **Docker builds** workflow.

## Prepare a worker

These commands require v0.34.0 or later. Run them under the service account on each worker, with the same Go version, `GOPATH`, `GOCACHE` and Docker context. Use a reviewed checkout of the target revision. The example starts in the FlowKernel repository root with a worker binary built from that checkout.

```sh
(cd worker && go build -o ../flowkernel-worker .)
./flowkernel-worker doctor go worker
./flowkernel-worker prepare go worker
./flowkernel-worker benchmark go worker
```

- **doctor** prints the toolchain and cache paths, verifies modules and resolves dependencies offline for host tests and the Linux ARM64 build. A successful check does not guarantee compilation or passing tests.
- **prepare** compiles host test binaries without running them and builds the Linux ARM64 target. Temporary outputs are removed. The normal Go build cache remains warm. Both packaged images run this step for the bundled module.
- **benchmark** starts with an empty temporary compiler cache and reuses it for a second pass. It prints milliseconds, output bytes and SHA-256 for each pass and fails on different hashes. Timings include test compilation and target compilation. They exclude downloads, dependency checks, test execution, queueing and artifact transfer. The module cache remains populated. Repeat on the intended host before setting a deadline.

If modules are missing, review `go.mod` and `go.sum` first. For private modules, export the approved proxy and private module settings in the shell. The worker disables Go's saved environment. Only the following opt-in variant runs `go mod download`, using temporary copies of both files. The default proxy is `https://proxy.golang.org`. Subsequent compilation stays offline.

```sh
./flowkernel-worker prepare go worker --download
```

For Docker workflows, use the exact approved image reference. Prefer a digest for reproducibility. The first command inspects the local image and reports its ID. If it is missing, the second command can pull it. Existing tags are reused. These checks do not run a container or install packages inside it.

```sh
./flowkernel-worker doctor image node:22-bookworm-slim
./flowkernel-worker prepare image node:22-bookworm-slim
```

The Go compiler cache, Docker image store and workflow dependency cache above are independent. Each preparation or diagnostic invocation has a 30-minute limit. Build deadlines are [configured separately](../infra/arm64/DEPLOY.md#build-timeouts).
