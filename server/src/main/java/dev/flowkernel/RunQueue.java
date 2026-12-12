package dev.flowkernel;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

@Service
class RunQueue {
    private final JdbcTemplate db;

    RunQueue(JdbcTemplate db) { this.db = db; }

    Optional<Long> submit(String job) {
        return db.queryForList("""
            INSERT INTO job_run(job) SELECT name FROM job WHERE name=? RETURNING id
            """, Long.class, job).stream().findFirst();
    }

    List<Map<String,Object>> recent() {
        return db.queryForList("SELECT * FROM job_run ORDER BY id DESC LIMIT 100");
    }

    Optional<Map<String,Object>> find(long id) {
        return db.queryForList("SELECT * FROM job_run WHERE id=?", id).stream().findFirst();
    }

    boolean cancel(long id) {
        return db.update("""
            UPDATE job_run SET status='CANCELLED', finished_at=now()
            WHERE id=? AND status='QUEUED'
            """, id) == 1;
    }

    record Claim(long id, String job) {}

    Optional<Claim> claim() {
        return db.query("""
            UPDATE job_run SET status='RUNNING', started_at=now()
            WHERE id=(SELECT id FROM job_run WHERE status='QUEUED'
                      ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
            RETURNING id, job
            """, (rs, i) -> new Claim(rs.getLong(1), rs.getString(2))).stream().findFirst();
    }

    void finish(long id, WorkerRunner.Result result) {
        db.update("""
            UPDATE job_run SET status=?, finished_at=now(), exit_code=?, elapsed_ms=?, output=?
            WHERE id=? AND status='RUNNING'
            """, result.status(), result.exitCode(), result.elapsedMs(), result.output(), id);
    }

    void recover() {
        db.update("""
            UPDATE job_run SET status='INTERRUPTED', finished_at=now(), output='Worker result unavailable'
            WHERE status='RUNNING' AND started_at < now() - interval '1 minute'
            """);
    }
}
