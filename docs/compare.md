# Choosing a CI server

Start with where the scheduler should run and who controls the build machines. These are deployment choices. We have not benchmarked these products against each other.

| System | Where jobs come from | Where code runs | When to consider it |
| --- | --- | --- | --- |
| FlowKernel | A self-hosted controller, PostgreSQL and the FlowKernel console | Local or remote Go workers. Container projects use a preloaded image. | You want to review a Git revision, follow a build and verify one output file on infrastructure you manage. |
| [GitHub Actions with self-hosted runners](https://docs.github.com/en/actions/reference/runners/self-hosted-runners) | GitHub assigns jobs to connected runners | Machines you register with GitHub | Your workflows already use GitHub Actions and you want to supply the compute. |
| [Jenkins](https://www.jenkins.io/doc/book/using/using-agents/) | A Jenkins controller coordinates jobs | Agents configured on the controller | Your team already operates Jenkins agents or maintains Jenkins pipelines. |
| [Woodpecker CI](https://woodpecker-ci.org/docs/administration/installation/supported-platforms) | A Woodpecker server receives events and schedules workflows | Agents with Docker, Kubernetes or local backends | You need an agent with a choice of execution backends, including Kubernetes. |

## Before moving a project

- FlowKernel reads `.flowkernel.yml`. Translate existing jobs into shell commands and declare the output path. GitHub Actions YAML and Jenkinsfiles cannot run directly.
- Start with a trusted repository. The quick-start demo builds its own Go worker. Its containers have no Docker socket. To try a [starter project](quickstart.md#starter-projects), use a separate Docker-capable worker and preload its image.
- Check your dependencies. Docker steps run without network access, so include dependencies in the image. The samples use tools already in the selected image.
- Verify the operating model with one repository before rolling out. Manual builds support remote worker selection. GitHub events run locally.
