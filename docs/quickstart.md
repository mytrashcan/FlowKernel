# Quick start and release guide

FlowKernel starts a private demo with PostgreSQL, the web console and two local workers. Use a Linux container engine on AMD64 or ARM64. The included project is FlowKernel’s own Go worker. There is no Docker socket mount, public webhook, deployment target or external build daemon in this setup.

## Start from the repository

From a complete Git clone, run `sh quickstart.sh` with Docker, BuildKit, Compose v2 with `--wait` support, Git and a POSIX shell. On Windows, use WSL with Docker integration. The first run downloads build images and dependencies, so startup time depends on network speed and hardware.

The build uses committed HEAD and its history. It ignores uncommitted edits to the application. Use a clean trusted checkout. Keep private forks and their images private. A GitHub source ZIP lacks the Git history needed for this mode.

## Start from a published release

From the [release](https://github.com/mytrashcan/FlowKernel/releases/latest), download `FlowKernel-vX.Y.Z.tar.gz` and `SHA256SUMS` into a new directory. The archive includes the tagged source and needs no local Git checkout. It builds with Docker if the prebuilt image is unavailable. Allow network access for dependencies. On Linux with GNU coreutils, run the following commands from that directory with exactly one installer archive.

```sh
(
  set -e
  set -- FlowKernel-v*.tar.gz
  [ "$#" -eq 1 ] && [ -f "$1" ] || exit 1
  archive=$1
  awk -v file="$archive" '$2 == file' SHA256SUMS | sha256sum -c -
  tar -xzf "$archive"
  sh quickstart.sh
)
```

Download standalone worker binaries only for [remote workers](remote-workers.md). The demo already includes its workers.

## First build

1. Run `sh quickstart.sh password` in a private terminal. Open [the console](http://127.0.0.1:8787/) and sign in as `admin`.
2. On an empty demo, the guide waits for a connected local worker that accepts jobs. Draining workers stay online but cannot take new work. Select **Review source** to check the current commit for `worker/go.mod`. Review the project before executing its code.
3. Select **Run demo build**. The worker runs tests and produces a Linux ARM64 executable, including when the host is AMD64.
4. Select **Verify artifact**. The browser checks the revision, size and SHA-256 of the downloaded bytes against the selected run. Use localhost or HTTPS for browser cryptography. Select **Open Builds** for logs and run history.

![Quick start with demo workers, repository connection and examples](first-build.png)

*Guide preview with simulated worker status.*

The guide never starts a build on its own. Admins can reopen it from the dashboard using **Quick start**. If the page reloads during a build, open **Builds** to check it before submitting another.

## Analyze your own project

Admins can choose **Quick start → Connect repository** immediately or after verifying the demo. The same form is available under **Administration → Repository management → Add repository**.

1. Enter a trusted HTTPS clone URL and branch. Select **Analyze repository** to [review the proposed commands](discovery.md). This does not require Git write access.
2. For a new workflow, download the ZIP, extract it at the repository root, review the file and push it to the selected branch. For an existing workflow, enter its directory and image. The image must match exactly.
3. Choose a permanent project ID and select **Verify and register**. The guide opens **Builds** with that repository selected. Registration does not queue a job.
4. Select **Check setup**. The controller fetches the configured branch and checks the selected commit for a directory and a regular manifest. After pushing a fix, use **Refresh commit** before checking again.
5. Select a [Docker-capable worker](remote-workers.md), preload the matching image and prepare dependencies for offline execution. Review the commit before selecting **Test & build**.

The bundled demo workers can build the Go example. They have no access to a Docker daemon. A successful file check says nothing about YAML syntax, image availability, dependency availability or whether tests will pass.

### Troubleshooting the first build

| Symptom | Next step |
| --- | --- |
| No local worker accepts the demo | Check the controller connection and worker logs. In **Operations**, resume a drained worker when maintenance is complete. |
| Branch changed | Refresh the commit and review the new revision. The build request checks it again. |
| Workflow missing | Check the selected module and branch. Commit `.flowkernel.yml` inside that module. Downloading a ZIP alone changes nothing in Git. |
| Docker cannot start | Check worker selection, daemon access and whether the exact registered image is available locally. |
| Interrupted build | Check for a replacement run and inspect the worker connection before resubmitting. |

## Starter projects

Sign in as an admin. Select **Quick start → Browse examples** before the first build or after verification. Choose C17, C++20, Java, Node.js, Python or Parallel checks. Compare the workflow, file list and expected result, then select **Download ZIP**. You can return to the guide without losing the verified run.

![Node.js starter with the workflow, project files and download](starter-projects.png)

### Take the Node.js example to a worker

1. Extract `flowkernel-node.zip` into an empty project directory. Check that the hidden `.flowkernel.yml` was included. Commit the files at the repository root and push to a Git service accessible to your controller.
2. On a trusted worker with Docker, run `docker pull node:22-bookworm-slim`. Leave the quick-start containers isolated. Use a controller set up for [remote workers](remote-workers.md) or a Docker-capable development installation. The default demo exposes only the web console.
3. [Register the project](../README.md#add-a-repository) with the same image and module `.`. Choose a worker allowed to build that source and select **Test & build**.
4. Check the test logs and download `index.html` (built at `dist/index.html`). For the Python starter, success produces test logs only.

The ZIP contains project files only. Browsing and downloading do not submit builds, contact a Git provider or change the worker configuration.

## Manage the demo

| Command | Effect |
| --- | --- |
| `sh quickstart.sh status` | Show service health and bound ports. |
| `sh quickstart.sh stop` | Stop the demo while retaining the database and artifacts. |
| `sh quickstart.sh` | Start again using the same credentials and volumes. |
| `FLOWKERNEL_PORT=8877 sh quickstart.sh` | Choose another loopback port if 8787 is busy. |

The default project is `flowkernel-demo`. Use a separate checkout and a different `FLOWKERNEL_PROJECT` for a second instance. Set that variable consistently for every command. The application data lives in Docker volumes. Keep `.data/quickstart/credentials` private and back it up separately. If the file is missing but the volumes remain, restore it before restarting. Generating new keys cannot recover old encrypted data. Avoid publishing Compose configuration output or pasting credentials into issues.

For a dedicated server, review the [ARM64 operations guide](../infra/arm64/DEPLOY.md) for monitoring, private access, backup and recovery.

## Release automation

The [workflow](../.github/workflows/release.yml) builds and tests each image on a native runner. A manual workflow dispatch builds and tests only. A matching version tag push enables the publishing steps. For a version tag or a resumed release, publication requires completed, successful main runs of Code quality, Docker builds, ARM64 migration and ARM64 deployment pilot for the exact commit. The latest qualifying run of each workflow wins. Pull request results and runs on feature branches do not count. Both native builds and the final publisher verify the checked-out commit against the preflight result.

Before tagging, fetch main and inspect the evidence from a checkout with authenticated GitHub CLI access.

```sh
git fetch origin main
python3 scripts/release-evidence.py "$(git rev-parse origin/main)" --repo mytrashcan/FlowKernel
```

If path filters skipped a workflow, dispatch that workflow on main while it points at the intended commit. Wait for completion and rerun the preflight. For a previous main commit, rerun its original check if available. An incomplete history, a failed check or an unavailable GitHub API stops publication. Confirm the application version and the native quick-start checks before tagging. The quality workflow exercises Go worker tests with the race detector on Linux.

The publishing jobs upload the tested AMD64 and ARM64 images to GHCR, create the tagged multi-platform index and attach the installer, native workers and SHA-256 manifest to a GitHub Release. The repository needs permission to write packages and releases. Check package visibility and try an anonymous pull before advertising a public installer.
