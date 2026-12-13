package dev.flowkernel;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.*;

@Service
class Operations {
    private final JdbcTemplate db;

    Operations(JdbcTemplate db) {
        this.db = db;
    }

    record Snapshot(
            Instant recordedAt,
            Map<String, Object> queue,
            Map<String, Object> workers,
            Map<String, Object> hour,
            List<Map<String, Object>> buckets) {}

    // The transaction fixes the window boundary and the row snapshot across all four queries.
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Snapshot snapshot() {
        var now = db.queryForObject("SELECT now()", java.sql.Timestamp.class).toInstant();
        var queue =
                db.queryForMap(
                        """
                        SELECT count(*) FILTER (WHERE status='QUEUED' AND available_at<=now()) AS ready,
                               count(*) FILTER (WHERE status='QUEUED' AND available_at>now()) AS delayed,
                               count(*) FILTER (WHERE status='WAITING') AS blocked,
                               count(*) FILTER (WHERE status='RUNNING') AS running,
                               coalesce(max(extract(epoch FROM now()-available_at))
                                   FILTER (WHERE status='QUEUED' AND available_at<=now()),0) AS oldest_seconds
                        FROM job_run WHERE status IN ('QUEUED','RUNNING','WAITING')
                        """);
        var workers =
                db.queryForMap(
                        """
                        SELECT count(*) AS registered,
                            count(*) FILTER (WHERE last_seen>now()-interval '6 seconds') AS online FROM worker_node
                        """);
        var hour =
                db.queryForMap(
                        """
                        SELECT count(*) AS completed,
                               count(*) FILTER (WHERE status='SUCCEEDED') AS succeeded,
                               count(*) FILTER (WHERE status<>'SUCCEEDED') AS failed,
                               percentile_cont(0.95) WITHIN GROUP (ORDER BY elapsed_ms) AS run_p95_ms,
                               percentile_cont(0.95) WITHIN GROUP (ORDER BY
                                   greatest(0,extract(epoch FROM started_at-available_at)*1000))
                                   FILTER (WHERE started_at IS NOT NULL) AS wait_p95_ms
                        FROM job_run WHERE finished_at>now()-interval '1 hour' AND finished_at<=now()
                          AND status IN ('SUCCEEDED','FAILED','TIMED_OUT','INTERRUPTED')
                        """);
        var buckets =
                db.queryForList(
                        """
                        WITH counts AS (
                            SELECT floor(extract(epoch FROM now()-finished_at)/300)::int AS slot,
                                   count(*) FILTER (WHERE status='SUCCEEDED') AS succeeded,
                                   count(*) FILTER (WHERE status<>'SUCCEEDED') AS failed
                            FROM job_run WHERE finished_at>now()-interval '1 hour' AND finished_at<=now()
                                AND status IN ('SUCCEEDED','FAILED','TIMED_OUT','INTERRUPTED')
                            GROUP BY 1
                        )
                        SELECT now()-s*interval '5 minutes' AS end_at,
                               coalesce(c.succeeded,0) AS succeeded, coalesce(c.failed,0) AS failed
                        FROM generate_series(11,0,-1) AS s LEFT JOIN counts c ON s=c.slot ORDER BY s DESC
                        """);
        return new Snapshot(now, queue, workers, hour, buckets);
    }
}
