# Generate a workflow from a Git repository

Use **Administration → Repository management → Add repository** as an administrator. Discovery reads the selected branch from an allowed HTTPS host. It works before registration. No Git write permission is needed.

1. Enter the final HTTPS clone URL and branch. Start with `.` for the build directory or enter a subdirectory to narrow the scan. For a private repository choose **Read token** and supply a repository-scoped username and token.
2. Select **Analyze repository**. Check the commit and choose the project directory and toolchain under **Detected project**. A monorepo can have several drafts. Directories with an existing `.flowkernel.yml` are listed separately.
3. Read the commands and image notes. Select **Download ZIP & fill settings**. Extract `flowkernel-workflow.zip` at the repository root. For example, choosing `web/package.json` creates `web/.flowkernel.yml` and fills in `web` as the build directory. Check hidden files before staging.
4. Review the Git diff. If the branch has changed, analyze it again before applying the draft. Adjust the toolchain, test runner and artifact path to match the project. Commit the reviewed workflow on your branch.
5. Preload the image on a trusted Docker worker and enter the same image in the registration form. Choose a permanent project ID and select **Verify and register**. Open **Builds**, review the new commit, then select **Test & build**.

![Project selector, workflow preview and image preparation instructions](discovery.png)

## Detection rules

| Files in one directory | Proposed workflow |
| --- | --- |
| `pom.xml` | Maven offline verification on JDK 21 |
| `build.gradle` or `build.gradle.kts` | Gradle offline build on JDK 21 |
| `package.json` | Run declared npm test and build scripts, in that order. Fall back to `node --test` when neither is available. |
| `go.mod` | Test and build all packages with the local Go toolchain |
| `pyproject.toml` or `requirements.txt` | Python unittest discovery |
| `Cargo.toml` | Cargo offline test and release build |
| `CMakeLists.txt` | Configure, build and run CTest. Supply an image with CMake, CTest and your compiler. |
| `main.c` or `main.cpp` | Compile a single file with GCC or G++ when no CMake project is present |

The generated version 1 workflows have no secrets, deployment actions or assumed artifact paths. Use an explicit `artifact` path to retain one file. Check that your tests actually run. A manifest alone does not specify the correct language version, package manager, workspace layout or test runner.

Docker steps run offline. Use vendored dependencies or an image with the required tools and dependencies available to the worker user. Change the image in both the YAML and the registration form if you prepare your own. The quick-start demo workers do not have Docker access.

## Boundaries

- Discovery reads Git tree metadata and selected package manifests. It never executes repository commands, queues builds, registers a project or pushes files. Project scripts and build plugins can run during a subsequent build. Review them first.
- The scan uses a temporary shallow fetch. Download size depends on the repository. Two analyses can run at a time. The tree listing is limited to 2 MiB, each inspected package manifest to 64 KiB and recognized directories to 24.
- Discovery follows the same module path rules as registration. It skips dependency and output directories such as `vendor`, `node_modules`, `target`, `dist` and `build`. It does not follow symlinks or submodules.
- A draft records the inspected revision in the console. Registration checks the branch again. Review the actual build revision before execution. For unknown projects or an existing workflow, [configure the project manually](../README.md#add-a-repository).
