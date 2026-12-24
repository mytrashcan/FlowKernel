# FlowKernel contributor guide

- Check `git status` before editing. Start each focused `feature/*` branch from an up-to-date `dev`. Run `./scripts/dev.ps1` before merging into `dev` and verify the integration checks there.
- Promote tested changes from `dev` to `main` for a release. Keep feature commits off `main` until promotion. Tag releases and build release packages from clean `main`. Keep `dev` synchronized after promotion.
- Write code, commit messages and documentation in English. Use Conventional Commits and record significant design decisions in `docs/architecture.md`.
- Cover behavior changes with tests. Review the diff and update the relevant examples, API reference and operating instructions.
- Report performance results with the test environment, workload and reproduction commands.
- Keep credentials, local tools, database files and generated builds out of Git.
- Target a single OCI Ampere A1 host with 2 OCPUs and 12 GB of RAM. Distinguish cross-build checks from tests on ARM64 hardware.
