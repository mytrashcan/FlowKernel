# Prepare an offline first build

Use a matching development worker and controller after v0.34.0. The bundled host Go workflow has [separate commands](build-cache.md#prepare-a-worker). The steps below are for Docker projects. Use a dedicated worker for trusted repositories. The demo controller has no Docker socket.

## Start with a clean snapshot

1. Review the module, its package configuration and its workflow. Commit the reviewed `.flowkernel.yml`. Select the registered project in **Builds** and confirm the branch, module, image and revision.
2. On a trusted checkout, export exactly the reviewed module. Copy this snapshot to each eligible worker through an approved channel. Keep Git credentials, unrelated files and secrets out of it. The worker accepts regular files up to 32 MiB in aggregate.
3. Use the worker service account and its Docker context. Make sure the running service and the CLI share the same absolute `FLOWKERNEL_CACHE_DIR`. Keep this directory private and outside the exported module. Use a matching worker binary on the operator's PATH.

Example for project `shop`, branch `main`, module `web` and a workflow with `cache: npm`. Run in a POSIX shell. Set `REVISION` to the reviewed full commit ID.

```sh
set -eu
mkdir snapshot
git archive --format=tar --output=web.tar "${REVISION:?set REVISION}:web"
tar -xf web.tar -C snapshot
export FLOWKERNEL_CACHE_DIR="$HOME/flowkernel-cache"
worker prepare image node:22-bookworm-slim
set -- ./snapshot --project shop --branch main --module web --image node:22-bookworm-slim
```

For a repository root, archive `"$REVISION"` and pass `--module .`. Use the registered image exactly. An image digest avoids changes under a mutable tag. The CLI checks the workflow image against the operator argument and resolves the local Docker image ID.

## Choose one preparation path

### Import an approved directory

This is the default. Point `FLOWKERNEL_DEPENDENCY_ROOT` at an operator-controlled directory. Populate only the packages required for this particular project and profile. Each archive is made available to builds in the matching scope. Never import a developer home directory, credentials, registry tokens or a shared cache containing unrelated private code.

```sh
export FLOWKERNEL_DEPENDENCY_ROOT=/srv/approved-packages
# Place the reviewed npm cache under /srv/approved-packages/shop/npm/
worker prepare deps "$@"
```

| Workflow | Directory below the approved root | Expected contents |
| --- | --- | --- |
| `cache: npm` | `shop/npm/` | Contents of an npm cache, including `_cacache` |
| `cache: pip` | `shop/pip/` | Compatible wheels directly in the directory |
| `cache: go` | `shop/go/` | Contents of a Go module cache |
| `cache: maven` | `shop/maven/` | Contents of a Maven local repository |
| `cache: gradle` | `shop/gradle/` | Dependency caches for the matching Gradle version |
| `cache: cargo` | `shop/cargo/` | Reviewed Cargo home without credentials, import only |

### Download through an approved network

Only a host operator can request `--download`. Use a **dedicated, egress-filtered Docker network** that permits the approved package endpoints and necessary checksum or artifact hosts. A Docker network name and a repository URL alone do not enforce an allowlist. The worker does not configure firewalls. Package managers can follow lockfile URLs, redirects or project configuration. Use the import path if these endpoints cannot be constrained.

The temporary container receives the full exported module. It runs a fixed package command in the resolved image as UID 10001, with a read-only root, temporary filesystem and the usual resource limits. Maven extensions and Gradle configuration can execute code. Review the source, image and registry before enabling this mode. Do not place credentials in the URL. No workflow step, controller token or Git checkout is supplied by the worker.

```sh
export FLOWKERNEL_PREP_NETWORK=approved-packages
export FLOWKERNEL_PACKAGE_REPOSITORY=https://registry.npmjs.org
worker prepare deps "$@" --download
```

Use the applicable row below when changing projects. Repeat the snapshot and CLI setup with that project's own ID, image, module and branch.

| Profile | Example image | Example repository | Preparation and offline check |
| --- | --- | --- | --- |
| npm | `node:22-bookworm-slim` | `https://registry.npmjs.org` | Locked install with lifecycle scripts disabled. Check with offline `npm ci`. |
| pip | `python:3.13-slim` | `https://pypi.org/simple` | Download wheels for `requirements.txt`. Check with a no-index dry run. No source distributions. |
| Go | `golang:1.27.5-bookworm` | `https://proxy.golang.org` | Download modules. Resolve host test dependencies with `GOPROXY=off`. |
| Maven | `maven:3.9-eclipse-temurin-21` | `https://repo.maven.apache.org/maven2` | Mirror repositories during `dependency:go-offline`. Run offline `dependency:resolve`. |
| Gradle | `gradle:8-jdk21` | `https://repo.maven.apache.org/maven2` | Add the repository and resolve resolvable configurations. The offline check uses the project's repositories. Keep repository identities consistent. |

Use pinned versions and recorded hashes where supported. A successful resolution cannot guarantee that every plugin, test or lifecycle script will run without extra files.

## Verify and build

```sh
worker doctor deps "$@"
worker doctor deps "$@" --verify
worker cache list shop
```

The first command checks the local image, input key and snapshot checksum without starting a container. It returns a nonzero exit code on a miss. The explicit probe resolves dependencies in a fresh offline container. It can evaluate build configuration and never runs workflow steps or updates the cache. Cargo supports only the checksum check.

Queue the reviewed commit on the same worker. Look for `[cache] source prepared` followed by `[cache] hit`. **Builds → Cache history by worker** summarizes successful builds in the current history. Repeat preparation on each eligible worker before selecting an automatic pool. Recheck after any [cache key change](build-cache.md).

## Maintenance

- Review `worker cache list shop` for local file names, sizes and the project total. It includes prepared snapshots and automatically saved entries written by the new worker. Pre-upgrade files have no project label and remain outside project accounting until replaced.
- To remove the project's labeled entries, drain the worker, wait for its active build and any preparation commands to finish, review the listing and run `worker cache clear shop --confirm`. Reprepare the required snapshots before resuming. The approved package directory is unaffected.
- Each prepared snapshot has a 128 MiB archive limit and at most 32,768 regular files. Each project can have up to 16 prepared entries. Budget disk space across projects separately from the 16 shared automatic slots. Preparation fails when the project limit is reached. Existing keys can still be refreshed.
- A busy publication lock can cause a save to be skipped. Retry after the active writer finishes. If a writer died, stop all writers using the directory and confirm none are active before removing the empty `.fk-publish` lock directory with `rmdir`.

## Reproduce the integration test

The [Docker builds workflow](../.github/workflows/docker.yml) runs five fixed public fixtures from [the worker integration test](../worker/dependencies_docker_test.go) on a disposable Linux runner. Each fixture starts with an empty cache, checks that inspection fails, prepares packages, resolves them offline and runs the first build without a network. A deliberately incomplete Python wheel directory passes the checksum check and fails resolution. The test changes the workflow and checks that the old snapshot no longer matches.
