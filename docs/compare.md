# FlowKernel vs Jenkins, GitHub Actions and Woodpecker

**A good reason to try FlowKernel** is a mixed repository on a private network. You want to see the proposed build commands for one directory before granting a worker permission to run them. You also want to operate the scheduler yourself.

## Try the same task in each tool

Suppose a repository has a Go library in `lib/`, a Node.js app in `web/` and an existing pipeline at the root. You only want to onboard the web app.

| Tool | First steps | When it fits |
| --- | --- | --- |
| **FlowKernel** | Analyze the branch, select `web/package.json` and review the image and commands. Export `web/.flowkernel.yml`, commit it and register the project. The root workflow stays untouched. | You want a module-specific draft and a review step before registration, with the controller and workers on your network. |
| **[Jenkins](https://www.jenkins.io/doc/pipeline/tour/hello-world/)** | Define the web stages in a Jenkinsfile and configure the pipeline. [Multibranch Pipeline](https://www.jenkins.io/doc/book/pipeline/multibranch/) can discover branches with Jenkinsfiles. | Keep Jenkins if your team already shares pipeline libraries, plugins or agent configurations. |
| **[GitHub Actions](https://docs.github.com/en/actions/get-started/continuous-integration)** | Start with a suggested workflow for the detected language or framework. Set the working directory and select a runner. | Keep GitHub scheduling and existing actions if you only need to [bring your own compute](https://docs.github.com/en/actions/concepts/runners/self-hosted-runners). |
| **[Woodpecker](https://woodpecker-ci.org/docs/usage/workflows)** | Activate the repository on the connected forge and define the web steps in a workflow. Choose an [agent backend](https://woodpecker-ci.org/docs/administration/configuration/agent). | Consider Woodpecker for a forge-driven setup or a Kubernetes backend. [Compare idle memory](demo-resources.md#idle-deployments). |

## What the draft saves you

In the [recorded example](discovery.gif), FlowKernel finds two candidate directories, suggests a Node image and includes the declared npm scripts. The download fills the build directory and image in the console. You can check the proposed file against the inspected commit before changing anything in Git.

The scan reads metadata and selected manifests. It does not execute scripts or test whether the build will pass. Check the [detection rules and limits](discovery.md#detection-rules) for your stack. You can also [configure a project manually](../README.md#add-a-repository).

## What migration costs

- **Translate existing jobs.** FlowKernel reads its own YAML. Port shared actions or Jenkins steps to commands and declare the output path. Try one repository before migrating a fleet.
- **Prepare offline builds.** The demo builds a Go worker without Docker access. For container jobs, preload the image on a trusted Docker worker and vendor dependencies or include them in the image. A job that downloads dependencies during execution needs changes.
- **Operate the controller and PostgreSQL.** Plan backups, worker credentials and updates. [Signed GitHub events](../README.md#github-automation) use local workers by default. Set `platform` to route pushes and eligible pull requests to an authorized [remote pool](remote-workers.md). Enable `retryLostLease` only for repeatable jobs.

## What we measured

The [resource report](demo-resources.md) compares three fresh, idle installations on each architecture. GitHub manages the Actions scheduler, so a runner-only sample would omit part of that system. The build timings cover FlowKernel alone. Use your own pipeline to compare throughput or time to first successful build.
