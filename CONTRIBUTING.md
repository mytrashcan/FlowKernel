# Contributing to FlowKernel

FlowKernel runs CI for trusted projects on a single host. Useful contributions include small reproducible bugs, working examples for new toolchains, accessibility fixes and tests for failure recovery.

Read the [code of conduct](CODE_OF_CONDUCT.md). For a suspected vulnerability, use [private reporting](SECURITY.md). For other changes, [search existing issues](https://github.com/mytrashcan/FlowKernel/issues) before opening a report. For a new workflow format, storage change or public API, explain the use case and compatibility impact before investing in a large patch.

## Local setup

Fork the repository and clone your fork. Follow the [Windows quick start](README.md#run-locally) for prerequisites. From the repository root, create a focused branch and run the checks.

```powershell
git switch -c fix/describe-the-change
./scripts/dev.ps1
```

The script builds the React console, tests and builds the Go worker, and runs Maven verification against local PostgreSQL. It resets the isolated `flowkernel_test` schema. Use a development database. Run `./scripts/dev.ps1 -Run` to inspect the console.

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
4. Open a pull request against `main`. Describe the observed behavior, changes, test results and any migration steps. Distinguish cross-compilation from execution on ARM64 hardware.

Contributions are accepted under the [Apache License 2.0](LICENSE).
