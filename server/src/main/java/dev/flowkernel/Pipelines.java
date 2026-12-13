package dev.flowkernel;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.*;

@Service
class Pipelines {
    private final JdbcTemplate db;

    Pipelines(JdbcTemplate db) {
        this.db = db;
    }

    PipelineSpec validate(String yaml) {
        return PipelineSpec.parse(
                yaml,
                new HashSet<>(
                        db.queryForList(
                                "SELECT name FROM job WHERE name<>'worker-ci'", String.class)));
    }

    @Transactional
    public long launch(String yaml) {
        var spec = validate(yaml);
        long id =
                db.queryForObject(
                        "INSERT INTO pipeline_run(name,definition) VALUES (?,?) RETURNING id",
                        Long.class,
                        spec.name(),
                        yaml);
        for (var step : spec.steps()) {
            db.update(
                    """
                    INSERT INTO job_run(pipeline_id,step_name,job,priority,retries,needs,status)
                    VALUES (?,?,?,?,?,string_to_array(?,','),?)
                    """,
                    id,
                    step.id(),
                    step.job(),
                    step.priority(),
                    step.retries(),
                    String.join(",", step.needs()),
                    step.needs().isEmpty() ? "QUEUED" : "WAITING");
        }
        return id;
    }

    List<Map<String, Object>> recent() {
        return db.queryForList(
                """
                SELECT id,name,status,created_at,finished_at FROM pipeline_run ORDER BY id DESC LIMIT 50
                """);
    }

    @Transactional(
            readOnly = true,
            isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public Optional<Map<String, Object>> find(long id) {
        return db
                .queryForList(
                        """
                        SELECT id,name,status,definition,created_at,finished_at FROM pipeline_run WHERE id=?
                        """,
                        id)
                .stream()
                .findFirst()
                .map(
                        row -> {
                            row.put(
                                    "steps",
                                    db.queryForList(
                                            """
                                            SELECT h.*,array_to_string(r.needs,',') AS dependencies
                                            FROM run_history h JOIN job_run r ON r.id=h.id
                                            WHERE h.pipeline_id=? ORDER BY h.id
                                            """,
                                            id));
                            return row;
                        });
    }

    @Transactional
    public void advance() {
        var ids =
                db.queryForList(
                        """
                        SELECT id FROM pipeline_run WHERE status='RUNNING'
                        ORDER BY checked_at,id LIMIT 32 FOR UPDATE SKIP LOCKED
                        """,
                        Long.class);
        for (long id : ids) advanceLocked(id);
    }

    private record Step(long id, String name, String status, String[] needs) {}

    private void advanceLocked(long id) {
        // A retry and its predecessor's terminal state are committed together.
        var latest =
                db.query(
                        """
                        SELECT DISTINCT ON(step_name) id,step_name,status,needs FROM job_run
                        WHERE pipeline_id=? ORDER BY step_name,attempt DESC
                        """,
                        (rs, i) ->
                                new Step(
                                        rs.getLong(1),
                                        rs.getString(2),
                                        rs.getString(3),
                                        (String[]) rs.getArray(4).getArray()),
                        id);
        var states = new HashMap<String, String>();
        for (var step : latest) states.put(step.name(), step.status());
        var failures = Set.of("FAILED", "TIMED_OUT", "CANCELLED", "INTERRUPTED", "SKIPPED");
        boolean changed;
        do {
            changed = false;
            for (var step : latest) {
                if (!"WAITING".equals(states.get(step.name()))) continue;
                var parents = Arrays.stream(step.needs()).map(states::get).toList();
                if (parents.stream().anyMatch(failures::contains)) {
                    db.update(
                            """
                            UPDATE job_run SET status='SKIPPED',finished_at=now(),output='Dependency did not succeed'
                            WHERE id=? AND status='WAITING'
                            """,
                            step.id());
                    states.put(step.name(), "SKIPPED");
                    changed = true;
                } else if (parents.stream().allMatch("SUCCEEDED"::equals)) {
                    db.update(
                            "UPDATE job_run SET status='QUEUED',available_at=now() WHERE id=? AND"
                                    + " status='WAITING'",
                            step.id());
                    states.put(step.name(), "QUEUED");
                }
            }
        } while (changed);
        if (Collections.disjoint(states.values(), Set.of("WAITING", "QUEUED", "RUNNING"))) {
            db.update(
                    "UPDATE pipeline_run SET status=?,finished_at=now() WHERE id=?",
                    states.values().stream().anyMatch(failures::contains) ? "FAILED" : "SUCCEEDED",
                    id);
        } else {
            db.update("UPDATE pipeline_run SET checked_at=now() WHERE id=?", id);
        }
    }
}
