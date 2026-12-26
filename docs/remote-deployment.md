# Publish an approved file to Docker or Compose over SSH

A Linux controller can publish one artifact to an existing Linux service. The receiver replaces a file and restarts a registered container or Compose service. Expect downtime during restart. Image pulls, migrations, container creation and changes to Compose configuration remain operator tasks.

## Prepare a disposable service

Install OpenSSH and Python 3.11+ on the destination. Use a dedicated account with access to a separate rootless Docker engine where possible. Access to a rootful Docker socket grants control of that host. Keep authorized keys, the receiver, Docker configuration and Compose files under administrator control.

1. Mount a directory such as `/srv/reports/public` read-only into the service. An individual file mount can retain the old inode after atomic replacement. Only the receiver should write the directory. Serve only the fixed release filename. Temporary files must remain inaccessible. Artifacts use mode 0644 and must contain no secrets.
2. Start the service before the first deployment. It must tolerate a missing release file. Expose a health endpoint reachable from the controller. Return HTTP 2xx and `X-FlowKernel-SHA256` with the lowercase SHA-256 of the release actually loaded. Missing and stale digests fail validation.
3. Install [receive.py](../infra/remote/receive.py) at `/opt/flowkernel/receive.py`. Create a private writable state directory outside the mount. Use a unique state path per slot. Start with absent state and release files.
4. Use a dedicated SSH key per destination. Pin the SSH host key through an independently verified channel. Add a restricted entry to the account's authorized keys. Replace the placeholder below with the public key. Keep each entry on one line.

For a Compose service named `web`, use an existing project with a fixed top-level project name.

```text
restrict,command="/usr/bin/python3 -I /opt/flowkernel/receive.py --slot reports-stage --file /srv/reports/public/release --state /srv/reports/private/stage.state --compose /etc/reports/compose.yaml --service web" ssh-ed25519 PUBLIC_KEY
```

For a standalone Docker container, omit `--compose` and set `--service` to the container name. The receiver account needs the correct Docker context in a non-interactive session. Keep one controller per destination.

## Register the target

Install the OpenSSH client on the controller. Set `FLOWKERNEL_DEPLOY_TARGETS` to an operator-owned JSON file and restart the controller. Create a private local directory for the approved copy and rollback files. The SSH key must work without a prompt or agent. Keep it readable only by the controller account.

```json
[
  {
    "source": "reports",
    "environment": "staging",
    "file": "/var/lib/flowkernel/reports-stage/release",
    "health": "https://stage.example.org/health",
    "remote": {
      "host": "stage.example.org",
      "port": 22,
      "user": "deploy",
      "slot": "reports-stage",
      "identity": "/etc/flowkernel/ssh/reports-stage",
      "knownHosts": "/etc/flowkernel/ssh/known_hosts"
    }
  }
]
```

Use the [normal approval flow](../README.md#deploy-an-artifact). Review the revision, target and digest. Production requires a different approver. Neither workflow nor browser can select a command, SSH host, file or service. A changed destination configuration invalidates the binding. Reject pending requests before changing a forced command or host mapping.

## Recover a failed publication

The controller records recovery intent before publication. The receiver checks the old digest, verifies the incoming stream (maximum 64 MiB), atomically replaces the file and restarts the service. The controller requires an acknowledgement and makes up to ten health attempts with half-second pauses.

On failure the controller sends back the previous verified file and checks its health. A failed first release is removed. If the result is `ROLLBACK_FAILED`, restore connectivity, inspect both digests and the registered destination, then use **Retry rollback**.

The receiver serializes requests and persists the deployment ID and phase. It rejects older operations and delayed publication after rollback. A controller restored from an older database may have lower IDs. Stop writers and reconcile the database, local copy, remote file and receiver state before enabling approvals again. Back up these paths together. Preserve private keys separately.

## Reproduce the drill

Run `python3 -B infra/remote/test_receive.py` on Linux for ordering and corruption tests. The [Docker workflow](../.github/workflows/docker.yml) runs [the SSH fixture](../scripts/verify-remote-deploy.sh) on a disposable Linux runner. It exercises production approval with Docker, staging with Compose, restart-time digest checks, unhealthy releases, failed recovery, retry and controller restart. SSH uses loopback on one host. Check latency and firewall rules separately on your hosts.
