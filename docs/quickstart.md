# Quick start and release guide

FlowKernel starts a private demo with PostgreSQL, the web console and two local workers. Use a Linux container engine on AMD64 or ARM64. The included project is FlowKernel’s own Go worker. There is no Docker socket mount, public webhook, deployment target or external build daemon in this setup.

## Start from the repository

From a complete Git clone, run `sh quickstart.sh` with Docker, BuildKit, Compose v2 with `--wait` support, Git and a POSIX shell. On Windows, use WSL with Docker integration. The first run downloads build images and dependencies, so startup time depends on network speed and hardware.

The build uses committed HEAD and its history. It ignores uncommitted edits to the application. Use a clean trusted checkout. Keep private forks and their images private. A GitHub source ZIP lacks the Git history needed for this mode.

## Start from a published release

When a version has a [release](https://github.com/mytrashcan/FlowKernel/releases) with a quick-start archive, download the attached `FlowKernel-vX.Y.Z.tar.gz` and `SHA256SUMS` into a new directory. The archive uses a prebuilt registry image and needs no local Git checkout. For a Linux system with GNU coreutils, substitute the actual version below.

```sh
version=v0.19.0
archive=FlowKernel-$version.tar.gz
awk -v file="$archive" '$2 == file' SHA256SUMS | sha256sum -c -
tar -xzf "$archive"
sh quickstart.sh
```

If the registry image is unavailable or private, use the repository instructions. Download standalone worker binaries only for [remote workers](remote-workers.md). The demo already includes its workers.

## First build

1. Run `sh quickstart.sh password` in a private terminal. Open [the console](http://127.0.0.1:8787/) and sign in as `admin`.
2. On an empty demo, the guide checks for a local worker. Select **Review source** to see the pinned commit. Review the project before executing its code.
3. Select **Run demo build**. The worker runs tests and produces a Linux ARM64 executable, including when the host is AMD64.
4. Select **Verify artifact**. The browser checks the revision, size and SHA-256 of the downloaded bytes against the selected run. Use localhost or HTTPS for browser cryptography. Select **Open Builds** for logs and run history.

![The first-build guide showing the two local workers](first-build.png)

The guide never starts a build on its own. Admins can reopen it from the dashboard using **Quick start**. If the page reloads during a build, open **Builds** to check it before submitting another.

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

The [workflow](../.github/workflows/release.yml) builds and tests each image on a native runner. A manual workflow dispatch builds and tests only. A matching version tag push enables the publishing steps. Maintainers should verify version fields, the tagged commit and both CI workflows before tagging.

The publishing jobs upload the tested AMD64 and ARM64 images to GHCR, create the tagged multi-platform index and attach the installer, native workers and SHA-256 manifest to a GitHub Release. The repository needs permission to write packages and releases. Check package visibility and try an anonymous pull before advertising a public installer.
