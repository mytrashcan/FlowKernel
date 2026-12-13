package dev.flowkernel;

import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.support.CronExpression;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.time.*;
import java.util.List;
import java.util.Map;

@Service
class Schedules {
    private static final ZoneId ZONE = ZoneId.of("Asia/Seoul");
    private final JdbcTemplate db;

    Schedules(JdbcTemplate db) {
        this.db = db;
    }

    static void validate(int priority, int retries) {
        if (priority < 0 || priority > 2 || retries < 0 || retries > 3)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
    }

    static OffsetDateTime next(String cron, Instant after) {
        try {
            if (cron.length() > 100) throw new IllegalArgumentException();
            var time = CronExpression.parse(cron).next(after.atZone(ZONE));
            if (time != null) return time.toOffsetDateTime();
        } catch (IllegalArgumentException | DateTimeException ignored) {
            // Invalid or non-recurring expression.
        }
        throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid schedule");
    }

    long create(String job, String cron, int priority, int retries) {
        validate(priority, retries);
        return db
                .queryForList(
                        """
                        INSERT INTO job_schedule(job,cron,priority,retries,next_at)
                        SELECT name,?,?,?,? FROM job WHERE name=? AND name<>'worker-ci' RETURNING id
                        """,
                        Long.class,
                        cron,
                        priority,
                        retries,
                        next(cron, Instant.now()),
                        job)
                .stream()
                .findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.BAD_REQUEST));
    }

    List<Map<String, Object>> list() {
        return db.queryForList("SELECT * FROM job_schedule WHERE NOT archived ORDER BY id DESC");
    }

    @Transactional
    void change(long id, String action) {
        var rows =
                db.queryForList(
                        """
                        SELECT cron FROM job_schedule WHERE id=? AND NOT archived FOR UPDATE
                        """,
                        String.class,
                        id);
        if (rows.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        switch (action) {
            case "pause", "remove" ->
                    db.update(
                            """
                            UPDATE job_schedule SET next_at=NULL, archived=? WHERE id=?
                            """,
                            action.equals("remove"),
                            id);
            case "resume" ->
                    db.update(
                            "UPDATE job_schedule SET next_at=? WHERE id=?",
                            next(rows.getFirst(), Instant.now()),
                            id);
            default -> throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        }
    }

    private record Due(long id, String cron) {}

    @Transactional
    public void dispatchDue() {
        var due =
                db.query(
                        """
                        SELECT id,cron FROM job_schedule WHERE NOT archived AND next_at <= now()
                        ORDER BY next_at,id LIMIT 50 FOR UPDATE SKIP LOCKED
                        """,
                        (rs, i) -> new Due(rs.getLong(1), rs.getString(2)));
        for (var row : due) {
            db.update(
                    """
                    INSERT INTO job_run(job,priority,retries,schedule_id,scheduled_at)
                    SELECT job,priority,retries,id,next_at FROM job_schedule WHERE id=?
                    """,
                    row.id());
            db.update(
                    "UPDATE job_schedule SET next_at=? WHERE id=?",
                    next(row.cron(), Instant.now()),
                    row.id());
        }
    }
}
