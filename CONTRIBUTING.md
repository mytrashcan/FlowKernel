# Contributing to FlowKernel

FlowKernel runs CI for trusted projects on a single host. Useful contributions include small reproducible bugs, working examples for new toolchains, accessibility fixes and tests for failure recovery.

Read the [code of conduct](CODE_OF_CONDUCT.md). For a suspected vulnerability, use [private reporting](SECURITY.md). For other changes, [search existing issues](https://github.com/mytrashcan/FlowKernel/issues) before opening a report. For a new workflow format, storage change or public API, explain the use case and compatibility impact before investing in a large patch.

## Branches

Start from the latest upstream `dev`. Use `feature/*` for new features and `fix/*` for bug fixes. Open pull requests from either branch type against `dev`.

Maintainers test the combined changes on `dev` and open a pull request from `dev` to `main` for review. Merge the pull request after review and successful checks. Keep `dev` after merging and synchronize it with `main` before the next cycle. Create version tags and release packages from a clean `main` checkout.

## Local setup

Fork the repository and clone your fork. Follow the [Windows quick start](README.md#run-locally) for prerequisites. From the repository root, create a focused branch and run the checks.

```powershell
git fetch https://github.com/mytrashcan/FlowKernel.git dev
git switch -c feature/describe-the-change FETCH_HEAD
./scripts/dev.ps1
```

The script builds the React console, tests and builds the Go worker, and runs Maven verification against local PostgreSQL. It resets the isolated `flowkernel_test` schema. Use a development database. Run `./scripts/dev.ps1 -Run` to inspect the console.

## Code quality

The [quality workflow](.github/workflows/quality.yml) runs on pull requests and pushes to `dev`, `main`, `feature/**` and `fix/**`. Use Node.js 22.13+ on the 22.x line or Node.js 24+, Python 3.11+, JDK 25 and Go 1.27.5. Run from the repository root. On Windows, open PowerShell 7 and run `. ./scripts/env.ps1` to load the local Java and Go toolchains.

```sh
npm ci --prefix frontend --ignore-scripts
npm run check --prefix frontend
python scripts/format-java.py
python scripts/test-cutover.py
python scripts/test-release-evidence.py
python scripts/check-version.py
cd worker
go vet ./...
```

Use `python3` if your system does not provide `python`. The Java check downloads a pinned google-java-format JAR into `.tools` on first use and verifies its SHA-256 before execution. The web check runs Prettier on console sources and JavaScript verification scripts, ESLint on the TypeScript sources and the TypeScript compiler without emitting files.

To apply formatting from the root, run `npm run format --prefix frontend` and `python scripts/format-java.py --write`. In the worker directory use `gofmt -w *.go` in a POSIX shell or `gofmt -w (Get-ChildItem -File -Filter '*.go').Name` in PowerShell. Leave generated code in `worker/rpc` unchanged. Review the result before committing.

Keep API transport and React rendering separate. Put subscription cleanup in the hook that opens the connection. Keep permission checks at the HTTP boundary and recheck access during long-lived streams. Name transaction boundaries explicitly when a single event updates multiple records.

## Choose checks for your change

| Area | What to verify |
| --- | --- |
| Queue, API or access | Add a regression test in [server tests](server/src/test/java/dev/flowkernel). Cover denied requests or competing workers when relevant. |
| Git or artifacts | After the build, run `./scripts/pg-tools.ps1` and `node scripts/verify-sources.mjs`. The test creates disposable repositories and a separate database. |
| Docker workflows | Follow the [image setup](README.md#add-a-repository) and enable `FLOWKERNEL_TEST_DOCKER=1` for the integration test on a trusted Linux Docker engine. Include a minimal workflow. |
| Console | Check keyboard navigation, errors and narrow layouts. See [accessibility](ACCESSIBILITY.md). |
| Documentation | Check relative links and try changed examples where possible. Flag commands you could not run. |

## Submit a pull request

1. Keep code, documentation and commit messages in English. Use a descriptive Conventional Commit such as `fix(queue): reject a late worker result`.
2. Include a test for changed behavior. Update [API documentation](docs/requirements.md) and [design decisions](docs/architecture.md) when relevant. For performance claims include the environment, workload and reproduction steps.
3. Review `git diff --cached` and run `git diff --cached --check`. Exclude credentials, private logs, local databases, tool installations and generated builds.
4. Open a pull request against `dev`. Describe the observed behavior, changes, test results and any migration steps. Distinguish cross-compilation from execution on ARM64 hardware.

Contributions are accepted under the [Apache License 2.0](LICENSE).

The quality workflow checks the controller and frontend versions with `python3 scripts/check-version.py`. On a tag, the version must also match the tag. The frontend check includes Node's built-in test runner for graph layout and session time formatting. The [CI recovery exercise](docs/recovery.md#ci-recovery-exercise) runs with the Docker integration suite.
