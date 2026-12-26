# Generate a workflow from a Git repository

Use **Administration → Repository management → Add repository** as an administrator. Discovery reads the selected branch from an allowed HTTPS host. It works before registration. No Git write permission is needed.

1. Enter the final HTTPS clone URL and branch. Start with `.` for the build directory or enter a subdirectory to narrow the scan. For a private repository choose **Read token** and supply a repository-scoped username and token.
2. Select **Analyze repository**. Check the commit and choose the project directory and toolchain under **Detected project**. A monorepo can have several drafts. Directories with an existing `.flowkernel.yml` are listed separately.
3. Review the detected input paths, commands and image notes. Edit the image, cache profile or steps for the selected project. Reset restores the generated draft. Edits stay in the browser and are lost on reanalysis or reload. Select **Download ZIP & fill settings**. Extract `flowkernel-workflow.zip` at the repository root. For example, choosing `web/package.json` creates `web/.flowkernel.yml` and fills in `web` as the build directory. Check hidden files before staging.
4. Review the Git diff. If the branch has changed, analyze it again before applying the draft. Adjust the toolchain, test runner and artifact path to match the project. Commit the reviewed workflow on your branch.
5. Preload the image on a trusted Docker worker and enter the same image in the registration form. Choose a permanent project ID and select **Verify and register**. Open **Builds**, review the new commit, then select **Test & build**.

The ZIP contains the previewed YAML. An edited draft supports 1 to 24 commands, up to 12,000 UTF-8 bytes across names and scripts and 16 KiB for the whole file. A multiline command remains one step. Preview validation cannot confirm that an image is available or a command will succeed. Editing a draft does not run it.

![Project selector, workflow preview and image preparation instructions](discovery.png)

## Detection rules

| Files in one directory | Proposed workflow |
| --- | --- |
| `pom.xml` | Maven offline verification on JDK 21 |
| `build.gradle` or `build.gradle.kts` | Gradle offline build on JDK 21 |
| `package.json` | Choose npm, pnpm or Yarn. Run declared test and build scripts in that order, or use `node --test` if neither exists. |
| `go.mod` | Test and build all packages with the local Go toolchain |
| `pyproject.toml` or `requirements.txt` | When requirements.txt is present, install wheels offline into the workspace before unittest discovery. Otherwise use the installed environment. |
| `Cargo.toml` | Cargo offline test and release build |
| `CMakeLists.txt` | Configure, build and run CTest. Supply an image with CMake, CTest and your compiler. |
| `main.c` or `main.cpp` | Compile a single file with GCC or G++ when no CMake project is present |

Maven, Gradle and Go drafts select the corresponding dependency cache. A local npm lockfile with an unambiguous npm manager adds `cache: npm`. A Python directory with `requirements.txt` uses `cache: pip`. [Prepare the selected cache](offline-dependencies.md) before the first build. Remove the cache field if your image intentionally supplies dependencies at the default package manager path. A cached workflow cannot request step secrets.

### Runtime and workspace hints

The selected module and its parents within the scan scope provide version files. The nearest file wins. The preview shows a suggested image family. Check the tag and exact patch version against images available on the worker.

| Runtime | Input | Suggested versions |
| --- | --- | --- |
| Java | `.java-version` | 11, 17 or 21 for Maven and Gradle |
| Go | `go` and a higher supported `toolchain` in go.mod | 1.23 through 1.27, default 1.27.5 |
| Python | `.python-version` | 3.10 through 3.14, default 3.13 |
| Node.js | `.nvmrc`, then `.node-version`, then local `engines.node` | 20, 22, 24 or 26. A range such as `>=20` triggers a review note and the default image (22). |

Node projects use a recognized `packageManager` declaration first, then the closest npm, pnpm or Yarn lockfile, then npm. Conflicting lockfiles or a declaration mismatch trigger a warning. A matching local npm or pnpm lockfile adds an offline frozen install. Preload the correct package manager and package store. Review Yarn installation manually because its CLI varies by generation.

A parent lockfile suggests a shared workspace. Discovery flags the dependency on a parent and omits automatic installation. A module build checks out only its own directory. For a workspace that needs sibling packages, generate or write the workflow at the workspace root. Scan from the root to include ancestor hints.

The generated version 1 workflows have no secrets, deployment actions or assumed artifact paths. Use an explicit `artifact` path to retain one file. Check that your tests actually run. A manifest alone does not specify the correct language version, package manager, workspace layout or test runner.

Docker steps run offline. Use vendored dependencies or an image with the required tools and dependencies available to the worker user. Change the image in both the YAML and the registration form if you prepare your own. The quick-start demo workers do not have Docker access.

## Boundaries

- Discovery reads Git tree metadata and selected package manifests. It never executes repository commands, queues builds, registers a project or pushes files. Project scripts and build plugins can run during a subsequent build. Review them first.
- The scan uses a temporary shallow fetch. Download size depends on the repository. Two analyses can run at a time. The tree listing is limited to 2 MiB, each inspected metadata file to 64 KiB and recognized directories to 24.
- Discovery follows the same module path rules as registration. It skips dependency and output directories such as `vendor`, `node_modules`, `target`, `dist` and `build`. It does not follow symlinks or submodules.
- A draft records the inspected revision in the console. Registration checks the branch again. Review the actual build revision before execution. For unknown projects or an existing workflow, [configure the project manually](../README.md#add-a-repository).
