# Dependency caching

Enable this for trusted Docker builds that repeatedly prepare the same dependencies. Each worker needs a private, writable directory. Keep it outside build artifacts and backups, on a local filesystem with atomic rename. Never share it across controllers or reuse a project ID for an unrelated repository.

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
| `gradle` | `GRADLE_USER_HOME=/tmp/fk-cache/gradle` | build and settings Gradle scripts (Groovy or Kotlin), gradle.properties, gradle.lockfile, libs.versions.toml, gradle-wrapper.properties |
| `cargo` | `CARGO_HOME=/tmp/fk-cache/cargo` | Cargo.toml, Cargo.lock, config.toml |

The worker scans these names recursively inside the selected module. Keys also include the workflow, project ID, branch, module, registered image and resolved Docker image ID. Editing the workflow forces a new key. A hit is read-only from the worker's perspective. Each run gets its own writable copy. A successful cold workflow can publish a snapshot after artifact collection. Concurrent cold runs can replace each other's snapshot.

## Limits and trust

- Only enable caching where all writers to the branch are trusted. Later builds can execute files prepared by earlier ones. Never store credentials under `/tmp/fk-cache`. Workflows requesting step secrets cannot opt in.
- The Docker sandbox still uses its original network, memory and tmpfs limits. Cache content counts toward tmpfs usage. No host directory is mounted into a build. A damaged checksum or a key mismatch results in a miss.
- A worker keeps 16 slots of up to 128 MiB of tar data each, plus headers and transient staging files. A key maps to one slot. A different key may evict that slot before it fills. Staging files older than one hour are reaped on subsequent saves. To clear all entries, stop the workers and replace the dedicated directory with an empty private one.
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
