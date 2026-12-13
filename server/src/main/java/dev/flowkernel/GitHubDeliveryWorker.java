package dev.flowkernel;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;

import tools.jackson.databind.json.JsonMapper;

import java.io.IOException;
import java.net.URI;
import java.net.http.*;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;

/** Durable inbox and status delivery for the single-controller installation. */
@Component
class GitHubDeliveryWorker {
    private final JdbcTemplate db;
    private final Builds builds;
    private final GitHubHooks hooks;
    private final TransactionTemplate tx;
    private final AtomicBoolean busy = new AtomicBoolean();
    private final HttpClient client =
            HttpClient.newBuilder()
                    .connectTimeout(Duration.ofSeconds(3))
                    .followRedirects(HttpClient.Redirect.NEVER)
                    .build();

    GitHubDeliveryWorker(
            JdbcTemplate db, Builds builds, GitHubHooks hooks, TransactionTemplate tx) {
        this.db = db;
        this.builds = builds;
        this.hooks = hooks;
        this.tx = tx;
    }

    @Scheduled(fixedDelay = 400)
    void dispatch() {
        if (!hooks.enabled() || !busy.compareAndSet(false, true)) return;
        Thread.startVirtualThread(
                () -> {
                    try {
                        drain();
                    } catch (RuntimeException e) {
                        System.getLogger("github")
                                .log(
                                        System.Logger.Level.WARNING,
                                        "GitHub delivery pass failed: "
                                                + e.getClass().getSimpleName());
                    } finally {
                        busy.set(false);
                    }
                });
    }

    record Delivery(
            long id,
            String source,
            String repository,
            String branch,
            String revision,
            String base,
            Long run,
            String status,
            int attempts,
            int reportAttempts) {}

    void drain() {
        var entries =
                db.query(
                        """
                        SELECT d.*,r.status FROM github_delivery d LEFT JOIN job_run r ON r.id=d.run_id
                        WHERE d.state IN ('RECEIVED','QUEUED') AND d.next_at<=now()
                        AND (d.reported IS NULL OR r.status NOT IN ('QUEUED','RUNNING'))
                        ORDER BY d.next_at,d.id LIMIT 10
                        """,
                        (rs, i) ->
                                new Delivery(
                                        rs.getLong("id"),
                                        rs.getString("source_id"),
                                        rs.getString("repository"),
                                        rs.getString("branch"),
                                        rs.getString("revision"),
                                        rs.getString("base_branch"),
                                        rs.getObject("run_id", Long.class),
                                        rs.getString("status"),
                                        rs.getInt("attempts"),
                                        rs.getInt("report_attempts")));
        for (var event : entries) {
            var hook = hooks.get(event.source);
            if (hook == null
                    || !hook.repository().equals(event.repository)
                    || !hook.allows(event.branch, event.base)) {
                state(event.id, "DISABLED");
                continue;
            }
            if (event.run == null) submit(event, hook);
            else report(event, hook);
        }
    }

    private void submit(Delivery e, GitHubHooks.Hook hook) {
        try {
            builds.sources()
                    .pinBranch(
                            e.source,
                            e.branch,
                            e.revision,
                            source ->
                                    tx.execute(
                                            ignored -> {
                                                if (e.base != null && source.image().isBlank())
                                                    throw new IllegalArgumentException();
                                                if (hook.cancelPrevious()) {
                                                    db.update(
                                                            """
                                                            UPDATE job_run r SET status='CANCELLED',finished_at=now(),output='Superseded by a newer commit'
                                                            FROM github_delivery d WHERE d.run_id=r.id AND d.source_id=? AND d.branch=?
                                                            AND d.revision<>? AND r.status IN ('QUEUED','RUNNING')
                                                            """,
                                                            e.source,
                                                            e.branch,
                                                            e.revision);
                                                }
                                                long run = builds.enqueue(source, e.revision, null);
                                                if (db.update(
                                                                """
                                                                UPDATE github_delivery SET state=?,run_id=?,next_at=now() WHERE id=? AND state='RECEIVED'
                                                                """,
                                                                hook.reports()
                                                                        ? "QUEUED"
                                                                        : "SUBMITTED",
                                                                run,
                                                                e.id)
                                                        != 1) throw new IllegalStateException();
                                                return run;
                                            }));
        } catch (ResponseStatusException failure) {
            int status = failure.getStatusCode().value();
            if (status == 409) state(e.id, "STALE");
            else if ((status == 429 || status == 503) && e.attempts < 4)
                db.update(
                        """
                        UPDATE github_delivery SET attempts=attempts+1,next_at=now()+?*interval '1 second' WHERE id=?
                        """,
                        1 << e.attempts,
                        e.id);
            else state(e.id, "FETCH_FAILED");
        } catch (IllegalArgumentException invalid) {
            state(e.id, "DISABLED");
        }
    }

    private void state(long id, String state) {
        db.update("UPDATE github_delivery SET state=? WHERE id=?", state, id);
    }

    private void report(Delivery e, GitHubHooks.Hook hook) {
        if (!hook.reports()) {
            state(e.id, "DISABLED");
            return;
        }
        // A delayed retry must not overwrite a subsequent result for the same SHA and context.
        if (db.queryForObject(
                """
                SELECT EXISTS(SELECT 1 FROM github_delivery WHERE source_id=? AND revision=? AND run_id>?)
                """,
                Boolean.class,
                e.source,
                e.revision,
                e.run)) {
            state(e.id, "SUPERSEDED");
            return;
        }
        String value =
                switch (e.status) {
                    case "RUNNING", "QUEUED" -> "pending";
                    case "SUCCEEDED" -> "success";
                    case "FAILED", "TIMED_OUT" -> "failure";
                    default -> "error";
                };
        try {
            String json =
                    JsonMapper.shared()
                            .writeValueAsString(
                                    Map.of(
                                            "state",
                                            value,
                                            "context",
                                            "FlowKernel/" + e.source,
                                            "description",
                                            "Build #" + e.run + " · " + e.status));
            var url =
                    URI.create(
                            hook.endpoint() + "/repos/" + e.repository + "/statuses/" + e.revision);
            var request =
                    HttpRequest.newBuilder(url)
                            .timeout(Duration.ofSeconds(5))
                            .header("Accept", "application/vnd.github+json")
                            .header("Authorization", "Bearer " + hook.statusToken())
                            .header("Content-Type", "application/json")
                            .header("User-Agent", "FlowKernel")
                            .POST(HttpRequest.BodyPublishers.ofString(json))
                            .build();
            var response = client.send(request, HttpResponse.BodyHandlers.discarding());
            if (response.statusCode() != 201) throw new IOException("Commit status rejected");
            db.update(
                    """
                    UPDATE github_delivery SET state=?,reported=?,report_attempts=0,next_at=now() WHERE id=?
                    """,
                    value.equals("pending") ? "QUEUED" : "REPORTED",
                    value,
                    e.id);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        } catch (IOException | IllegalArgumentException failure) {
            db.update(
                    """
                    UPDATE github_delivery SET state=?,report_attempts=report_attempts+1,next_at=now()+?*interval '1 second'
                    WHERE id=?
                    """,
                    e.reportAttempts >= 5 ? "REPORT_FAILED" : "QUEUED",
                    2 << e.reportAttempts,
                    e.id);
        }
    }
}
