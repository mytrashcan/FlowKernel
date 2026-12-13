package dev.flowkernel;

import static org.assertj.core.api.Assertions.*;

import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;

@SpringBootTest(
        properties = {
            "flowkernel.dispatch=false",
            "spring.flyway.default-schema=flowkernel_test",
            "spring.datasource.hikari.schema=flowkernel_test"
        })
@Transactional
class OperationsTest {
    @Autowired Operations operations;
    @Autowired JdbcTemplate db;

    @BeforeEach
    void reset() {
        assertThat(db.queryForObject("SELECT current_schema()", String.class))
                .isEqualTo("flowkernel_test");
        db.update("DELETE FROM flowkernel_test.job_run");
        db.update("DELETE FROM flowkernel_test.worker_node");
    }

    @Test
    void emptyWindowIsNotZeroLatency() {
        var snap = operations.snapshot();
        assertThat(snap.buckets()).hasSize(12);
        assertThat(snap.hour()).containsEntry("completed", 0L).containsEntry("run_p95_ms", null);
    }

    @Test
    void backlogIsNotCappedAndExcludesFutureRetries() {
        db.update("INSERT INTO job_run(job) SELECT 'success' FROM generate_series(1,132)");
        db.update(
                """
                INSERT INTO job_run(job,status,available_at) VALUES
                ('success','QUEUED',now()+interval '1 minute'),('success','WAITING',now()),
                ('success','QUEUED',now()-interval '150 seconds'),('success','RUNNING',now())
                """);
        db.update(
                "INSERT INTO worker_node(name,platform,last_seen) VALUES"
                        + " ('up','test',now()),('down','test',now()-interval '10 seconds')");
        var snap = operations.snapshot();
        assertThat(snap.queue())
                .containsEntry("ready", 133L)
                .containsEntry("delayed", 1L)
                .containsEntry("blocked", 1L)
                .containsEntry("running", 1L);
        assertThat(((Number) snap.queue().get("oldest_seconds")).doubleValue()).isEqualTo(150);
        assertThat(snap.workers()).containsEntry("registered", 2L).containsEntry("online", 1L);
    }

    @Test
    void windowAndBucketsAgreeOnBoundaries() {
        db.update(
                """
                INSERT INTO job_run(job,status,finished_at,elapsed_ms) VALUES
                ('success','SUCCEEDED',now(),100),('failure','FAILED',now()-interval '5 minutes',200),
                ('success','SUCCEEDED',now()-interval '60 minutes',9000),
                ('slow','TIMED_OUT',now()-interval '59 minutes',300),
                ('success','INTERRUPTED',now(),null),('success','CANCELLED',now(),null),
                ('success','SKIPPED',now(),null)
                """);
        db.update(
                "UPDATE job_run SET available_at=finished_at-interval '10"
                        + " seconds',started_at=finished_at-interval '8 seconds'");
        var snap = operations.snapshot();
        assertThat(snap.hour())
                .containsEntry("completed", 4L)
                .containsEntry("failed", 3L)
                .containsEntry("run_p95_ms", 290.0)
                .containsEntry("wait_p95_ms", 2000.0);
        assertThat(snap.buckets().getFirst()).containsEntry("failed", 1L);
        assertThat(snap.buckets().getLast())
                .containsEntry("succeeded", 1L)
                .containsEntry("failed", 1L);
        assertThat(snap.buckets().get(10)).containsEntry("failed", 1L);
    }
}
