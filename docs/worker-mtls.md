# Worker mTLS lab

Available from v0.28 onward in source builds. Use a disposable controller and trusted worker on an isolated network. The default [SSH path](remote-workers.md#3-connect-over-ssh) remains available for workers without `requireTls`. The release installer for v0.27 does not contain these commands.

## What changes

An administrator chooses the transport per worker in the existing registry. A direct connection requires the registered token, a certificate from the configured client CA, the matching worker URI and an active certificate pin. The existing source grants, platform and lease checks still apply. Local worker tokens cannot authenticate on the new port. A TLS-only worker cannot use the original port.

| Location | Files to keep there |
| --- | --- |
| Offline signing host | A copy of the approved registry and a dedicated issuer directory containing `ca.pem` and `ca.key`. Keep this key away from the controller, workers and build mounts. |
| Controller | Registry, listener configuration, server certificate and key, public client CA bundle and active pins. |
| Worker | Unique token, worker private key, signed certificate and public controller CA bundle. |

Use dedicated service accounts. A host Go build runs under the worker account and could read files available to that account. Only register trusted projects. The controller and worker strip transport settings from build command environments.

## Enroll a test worker

1. Build the matching binaries and [register the worker](remote-workers.md#2-configure-the-controller). Add `"requireTls": true` to the entry for `arm-builder`. Use a JSON boolean. Omit the field for an existing SSH worker. Check all field names before upgrading. Unknown fields, duplicate keys and invalid values now stop registry loading.
2. On the worker, create a new directory and key. Send only `identity/worker.csr` through an authenticated administrative channel. Verify the request and its sender before signing.

```sh
umask 077
./flowkernel-worker cert request arm-builder identity
```

3. On the offline host, use the same binary with the approved registry, request, issuer directory and a new output path. The command verifies the request signature and identity and issues a seven-day client certificate. The issuer must remain valid for the full period. The command prints one pin containing the name, serial and SHA-256 fingerprint.

```sh
./flowkernel-worker cert issue arm-builder workers.json worker.csr issuer worker.pem > arm-builder.pin
```

4. Deliver `worker.pem` to the worker's `identity` directory and the pin to the controller administrator. Install the public controller CA bundle there on the worker as `identity/controllers.pem`. Keep `worker.key` on the worker.
5. On the controller, set `FLOWKERNEL_MTLS_DIR` to an absolute directory containing the files below. Keep `FLOWKERNEL_REMOTE_WORKERS` set to the registry. Use a dedicated private interface, restrict inbound access to the test worker network and leave the existing plaintext listener on loopback. Restart after draining work.

| File | Content |
| --- | --- |
| `listen` | One literal interface address, a space and a dedicated port, e.g. `10.1.0.4 9798`. Wildcards are rejected. |
| `server.pem`, `server.key` | PEM certificate chain with a matching DNS or IP SAN and its unencrypted PKCS#8 key. |
| `clients.pem` | Public PEM trust bundle for worker issuers. |
| `pins` | One complete pin per line. An empty file denies every direct worker. Missing or malformed pins deny all direct requests. |

6. On the worker, choose the controller name in its certificate and use the new port. Both TLS settings are required together.

```sh
FLOWKERNEL_GRPC=tls://ci.internal.example:9798 \
FLOWKERNEL_WORKER_TLS="$PWD/identity" \
FLOWKERNEL_TOKEN="$(cat worker.token)" \
./flowkernel-worker serve arm-builder
```

Check **Builds** for a recent heartbeat. Target the worker explicitly, submit a trusted revision and compare the downloaded artifact with the expected bytes.

## Rotate, revoke or revert

- **Renew** before day seven. Create a new key in a fresh directory and issue another certificate. Atomically replace `pins` with a file containing both old and new pins plus all other workers' pins. [Drain the worker](remote-workers.md#drain-a-worker), restart with the new directory and check its heartbeat. Resume assignments, verify a build and remove only the old pin. The worker reads its certificate at process startup.
- **Revoke** by removing the compromised pin. The next RPC on an established channel is checked again. Already accepted calls may finish. If a lease expires, the existing single-retry policy applies. Rotate the token too if it could have leaked.
- **Replace a CA** by overlapping the old and new trust bundles before issuing replacements. Restart each process whose trust bundle changes. Only the pins file is read on every call. Mount its parent directory so atomic replacements remain visible.
- **Return to SSH** by draining the worker, removing its pins and omitting its `requireTls` field. Unset `FLOWKERNEL_MTLS_DIR` when no direct workers remain. Restart the controller, clear `FLOWKERNEL_WORKER_TLS` and follow the [SSH instructions](remote-workers.md#3-connect-over-ssh). The worker never switches transports automatically.

## Verification scope

Run the [source integration suite](remote-workers.md#reproduce-the-integration-test) to check token separation, missing, expired and untrusted certificates, wrong identities, live pin changes, artifact delivery and an explicit return to loopback. The Linux transfer test breaks an encrypted connection during upload. The ARM64 migration job exercises a separate worker container after restore. Separate physical hosts, sustained load and resource measurements on the target OCI host remain open.
