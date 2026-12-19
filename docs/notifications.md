# Build result notifications

A single controller can send Slack and Discord webhook messages and SMTP email for selected projects. No destinations are enabled by default. Only configure destinations approved to receive the project ID and commit metadata.

## Configure the controller

Point `FLOWKERNEL_NOTIFICATIONS` at a private JSON file readable by the controller. Keep it outside Git and the build volume. Set restrictive permissions and mount it read-only in the controller. The controller loads up to 32 routes at startup and rejects invalid or duplicate configurations. Restart the controller after changes.

```json
[
  {
    "source": "reports",
    "channel": "slack",
    "url": "https://hooks.slack.com/services/REPLACE/THIS/VALUE",
    "failuresOnly": true
  },
  {
    "source": "reports",
    "channel": "discord",
    "url": "https://discord.com/api/webhooks/REPLACE/TOKEN"
  },
  {
    "source": "ledger",
    "channel": "email",
    "host": "smtp.example.org",
    "port": 587,
    "from": "ci@example.org",
    "to": "team@example.org"
  }
]
```

Replace the examples with your own destinations. Use one email recipient per route. Add both `username` and `password` for authenticated SMTP. Remote mail requires STARTTLS and hostname verification. Implicit TLS is unsupported. HTTP callbacks and plaintext SMTP are allowed only on literal loopback `127.0.0.1` for local receivers. Slack and Discord use the HTTPS hosts above with no custom ports, query parameters or redirects.

Each message contains only the service name, project ID, build ID, terminal status and first 12 characters of the revision. An example is `FlowKernel | reports #42 | FAILED | 0123456789ab`. Logs, branch names, command strings, secret values, worker output and artifacts stay out of the payload. A route with `failuresOnly` sends failed, interrupted and timed-out attempts. Otherwise it also sends successful and cancelled attempts. Each retry of a build has its own ID.

## Delivery and recovery

The controller registers opaque route identifiers in PostgreSQL. A terminal status change queues one row per matching route in the same transaction. Previously completed runs are not replayed when a route is added. Delivery happens outside the build transaction. A successful webhook returns HTTP 2xx. Failed sends retry after 10, 40 and 90 seconds. An interrupted attempt can be reclaimed after two minutes. Network failures never change the recorded build result.

A receiver can get a duplicate if it accepts a message just before the controller loses its acknowledgement. Use the project and run ID to identify duplicates. Pending deliveries for removed or replaced routes become disabled on startup. Only restore the private configuration after checking the destination and any pending rows in a restored database. Use one active controller per database.

Inspect delivery state without reading credentials.

```sql
SELECT b.source_id, n.run_id, left(n.route, 12) AS destination,
       n.state, n.attempts, n.due_at
FROM flowkernel.build_notification n
JOIN flowkernel.ci_build b ON b.run_id = n.run_id
ORDER BY n.run_id DESC LIMIT 50;
```

The integration tests use local HTTP and SMTP fixtures. Run `./scripts/dev.ps1` for queue, retry, restart and payload checks. The Docker CI job also submits a real build and verifies its Slack payload through a loopback server. No live provider credentials are required.
