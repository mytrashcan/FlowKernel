package dev.flowkernel;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.Map;
import java.util.Optional;

@Service
class RunQueue {
    private final JdbcTemplate db;

    RunQueue(JdbcTemplate db) {
        this.db = db;
    }

    Optional<Long> submit(String job) {
        return submit(job, 1, 0);
    }

    Optional<Long> submit(String job, int priority, int retries) {
        Schedules.validate(priority, retries);
        return db
                .queryForList(
                        """
                        INSERT INTO job_run(job,priority,retries) SELECT name,?,? FROM job WHERE name=? AND name<>'worker-ci' RETURNING id
                        """,
                        Long.class,
                        priority,
                        retries,
                        job)
                .stream()
                .findFirst();
    }

    List<Map<String, Object>> recent() {
        return db.queryForList("SELECT * FROM run_history ORDER BY id DESC LIMIT 100");
    }

    List<Map<String, Object>> recent(ProjectAccess.Scope scope) {
        return db.queryForList(
                """
                SELECT h.*, (h.job<>'worker-ci' OR ? OR b.source_id=ANY(?::text[])) AS project_writable
                FROM run_history h LEFT JOIN ci_build b ON h.id=b.run_id
                WHERE h.job<>'worker-ci' OR ? OR b.source_id=ANY(?::text[])
                ORDER BY h.id DESC LIMIT 100
                """,
                scope.admin(),
                scope.operators(),
                scope.admin(),
                scope.sources());
    }

    Optional<Map<String, Object>> find(long id) {
        return db.queryForList("SELECT * FROM run_history WHERE id=?", id).stream().findFirst();
    }

    boolean cancel(long id) {
        return db.update(
                        """
                        UPDATE job_run SET status='CANCELLED', finished_at=now()
                        WHERE id=? AND status='QUEUED'
                        """,
                        id)
                == 1;
    }

    record Claim(long id, String job) {}

    record Result(String status, Integer exitCode, long elapsedMs, String output) {}

    Optional<Claim> claimFor(String worker, java.util.UUID token) {
        return claimFor(worker, token, null, null);
    }

    Optional<Claim> claimFor(
            String worker, java.util.UUID token, String platform, String[] sources) {
        return claimFor(worker, token, platform, sources, null);
    }

    // Let a healthy peer take a replacement before retrying on the host that lost its lease.
    Optional<Claim> claimFor(
            String worker,
            java.util.UUID token,
            String platform,
            String[] sources,
            String[] grants) {
        return db
                .query(
                        """
                        UPDATE job_run SET status='RUNNING', started_at=now(),
                            worker_name=?, lease_token=?, lease_until=now()+interval '8 seconds'
                        WHERE id=(SELECT r.id FROM job_run r LEFT JOIN ci_build b ON b.run_id=r.id
                                  WHERE status='QUEUED' AND ((?::text IS NULL AND b.target_platform IS NULL)
                                    OR ((b.target_worker IS NULL OR b.target_worker=?)
                                        AND b.target_platform=? AND b.source_id=ANY(?::text[])))
                                  AND available_at<=now()
                                  AND CASE WHEN b.target_platform IS NOT NULL AND b.target_worker IS NULL
                                            AND r.retry_of IS NOT NULL AND r.created_at>now()-interval '1 second'
                                      THEN NOT EXISTS (
                                          SELECT 1 FROM job_run prior JOIN worker_node peer ON peer.platform=b.target_platform
                                          WHERE prior.id=r.retry_of AND prior.worker_name=? AND peer.name<>prior.worker_name
                                            AND (peer.name||':'||b.source_id)=ANY(?::text[])
                                            AND NOT peer.draining AND peer.last_seen>now()-interval '2 seconds'
                                            AND NOT EXISTS (SELECT 1 FROM job_run busy
                                                WHERE busy.worker_name=peer.name AND busy.status='RUNNING'))
                                      ELSE true END
                                  ORDER BY priority DESC,r.id LIMIT 1 FOR UPDATE OF r SKIP LOCKED)
                        RETURNING id, job
                        """,
                        (rs, i) -> new Claim(rs.getLong(1), rs.getString(2)),
                        worker,
                        token,
                        platform,
                        worker,
                        platform,
                        sources,
                        worker,
                        grants)
                .stream()
                .findFirst();
    }

    void finish(long id, Result result) {
        db.update(
                """
                WITH done AS (UPDATE job_run SET status=?, finished_at=now(), exit_code=?, elapsed_ms=?, output=?
                WHERE id=? AND status='RUNNING' RETURNING *)
                INSERT INTO job_run(job,priority,retries,attempt,retry_of,available_at,schedule_id,pipeline_id,step_name,needs)
                SELECT job,priority,retries,attempt+1,id,now()+interval '2 seconds' * (1 << (attempt-1)),
                    schedule_id,pipeline_id,step_name,needs
                FROM done WHERE job<>'worker-ci' AND status IN ('FAILED','TIMED_OUT') AND attempt<=retries
                """,
                result.status(),
                result.exitCode(),
                result.elapsedMs(),
                result.output(),
                id);
    }

    // Serialize replacement creation with supersession so cancellation cannot miss a new attempt.
    static void lockRecovery(JdbcTemplate db) {
        db.execute("SELECT pg_advisory_xact_lock(171831, 1)");
    }

    @org.springframework.transaction.annotation.Transactional
    public void recover() {
        lockRecovery(db);
        db.update(
                """
                WITH lost AS (
                    UPDATE job_run SET status='INTERRUPTED', finished_at=now(), output='Worker result unavailable'
                    WHERE status='RUNNING' AND COALESCE(lease_until,started_at) <= now()
                    RETURNING id,job,priority,retries,attempt
                ), replacement AS (
                    INSERT INTO job_run(job,priority,retries,attempt,retry_of)
                    SELECT l.job,l.priority,l.retries,l.attempt+1,l.id
                    FROM lost l JOIN ci_build b ON b.run_id=l.id
                    WHERE l.job='worker-ci' AND l.attempt=1 AND l.retries=1
                      AND b.target_worker IS NULL AND b.target_platform IS NOT NULL
                    RETURNING id,retry_of
                )
                INSERT INTO ci_build(run_id,revision,source_id,branch,module_dir,image,target_platform)
                SELECT n.id,b.revision,b.source_id,b.branch,b.module_dir,b.image,b.target_platform
                FROM replacement n JOIN ci_build b ON b.run_id=n.retry_of
                """);
    }
}
