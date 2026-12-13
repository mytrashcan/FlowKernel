# Security policy

## Supported versions

Security fixes target the current `main` branch. Earlier snapshots have no separate maintenance branches. Include the commit SHA or the ARM64 package’s `REVISION` in your report.

## Report a vulnerability privately

Use [Report a vulnerability](https://github.com/mytrashcan/FlowKernel/security/advisories/new) in the repository’s Security tab. Keep sensitive reports out of public issues, pull requests and build logs.

Include the affected component, revision, operating system, deployment mode and minimum permissions required. Describe the expected behavior, observed impact and steps to reproduce in a disposable environment you control. Replace credentials, private source URLs, account identifiers and customer data with synthetic examples.

The maintainer will use the private advisory to clarify the report, assess affected versions and coordinate a fix and disclosure. Please keep details private while the report is under review. There is no guaranteed response time.

## Operating assumptions

- Run reviewed code and trusted images. Workflow authors can request project secrets. Literal log masking cannot prevent deliberate disclosure.
- Keep the console and worker control plane on a trusted network boundary. The built-in Go builder executes code directly in the worker environment.
- Treat each [remote worker](docs/remote-workers.md) as trusted for all permitted projects, including their requested secrets. Use distinct random tokens, verify the SSH host key and keep both ends of the gRPC tunnel on loopback. A platform label is self-reported.
- Keep master keys separate from database backups. Never attach `.env`, `.data/`, Git tokens, database dumps or unredacted logs to a report. If a credential was exposed, revoke it with its issuer.

See the [architecture decisions](docs/architecture.md) and [recovery guide](docs/recovery.md) for details.

## GitHub and deployment configuration

Treat hook configuration as a secret. Keep deployment paths, health endpoints and status API hosts under administrator control. Restrict write access to trusted branches, including those matching PR head rules. The webhook verifies the sender and commit identity. Code review remains the repository owner’s responsibility.
