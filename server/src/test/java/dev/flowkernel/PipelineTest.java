package dev.flowkernel;

import static org.assertj.core.api.Assertions.*;

import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.concurrent.Executors;

@SpringBootTest(
        properties = {
            "flowkernel.dispatch=false",
            "spring.flyway.default-schema=flowkernel_test",
            "spring.datasource.hikari.schema=flowkernel_test"
        })
class PipelineTest {
    @Autowired Pipelines pipelines;
    @Autowired RunQueue queue;
    @Autowired JdbcTemplate db;
    private static final String GRAPH =
            """
            name: branch
            steps:
              merge: {job: success, needs: [a,b]}
              a: {job: inventory}
              b: {job: success}
              tail: {job: success, needs: [merge]}
            """;

    @BeforeEach
    void reset() {
        assertThat(db.queryForObject("SELECT current_schema()", String.class))
                .isEqualTo("flowkernel_test");
        db.update("DELETE FROM flowkernel_test.job_run");
        db.update("DELETE FROM flowkernel_test.pipeline_run");
    }

    private long claim() {
        return queue.claimFor(null, java.util.UUID.randomUUID()).orElseThrow().id();
    }

    private void complete(long id, boolean ok) {
        queue.finish(id, new RunQueue.Result(ok ? "SUCCEEDED" : "FAILED", ok ? 0 : 1, 1, ""));
        pipelines.advance();
    }

    private String state(String step) {
        return db.queryForObject(
                "SELECT status FROM job_run WHERE step_name=? ORDER BY attempt DESC LIMIT 1",
                String.class,
                step);
    }

    @Test
    void validateWithoutPersisting() {
        assertThat(pipelines.validate(GRAPH).steps())
                .extracting(PipelineSpec.Step::id)
                .containsExactly("a", "b", "merge", "tail");
        for (String invalid :
                new String[] {
                    GRAPH.replace("[a,b]", "[missing]"),
                    GRAPH.replace("[a,b]", "[tail]"),
                    GRAPH.replace("inventory", "unknown"),
                    GRAPH.replace("job: inventory", "job: success, retries: 4"),
                    GRAPH.replace("job: inventory", "job: success, run: bad"),
                    GRAPH.replace("b: {", "a: {"),
                    GRAPH.replace("[a,b]", "[a,a]"),
                    "!!java.lang.Object {}",
                    "name: test\nsteps: {}"
                }) {
            assertThatThrownBy(() -> pipelines.launch(invalid))
                    .isInstanceOf(PipelineSpec.Invalid.class);
        }
        assertThat(pipelines.recent()).isEmpty();
        assertThat(queue.recent()).isEmpty();
    }

    @Test
    void bothParentsMustSucceed() throws Exception {
        long id = pipelines.launch(GRAPH);
        long first = claim(), second = claim();
        complete(first, true);
        assertThat(state("merge")).isEqualTo("WAITING");
        queue.finish(second, new RunQueue.Result("SUCCEEDED", 0, 1, ""));
        try (var executor = Executors.newFixedThreadPool(2)) {
            var a = executor.submit(pipelines::advance);
            var b = executor.submit(pipelines::advance);
            a.get();
            b.get();
        }
        assertThat(state("merge")).isEqualTo("QUEUED");
        complete(claim(), true);
        complete(claim(), true);
        assertThat(pipelines.find(id).orElseThrow()).containsEntry("status", "SUCCEEDED");
        assertThat(queue.recent()).hasSize(4);
    }

    @Test
    void failureSkipsDescendantsOnly() {
        long id = pipelines.launch(GRAPH);
        complete(claim(), false);
        assertThat(state("merge")).isEqualTo("SKIPPED");
        assertThat(state("tail")).isEqualTo("SKIPPED");
        assertThat(state("b")).isEqualTo("QUEUED");
        assertThat(pipelines.find(id).orElseThrow()).containsEntry("status", "RUNNING");
        complete(claim(), true);
        assertThat(pipelines.find(id).orElseThrow()).containsEntry("status", "FAILED");
    }

    @Test
    void retryRetainsDependencies() {
        long id =
                pipelines.launch(
                        GRAPH.replace(
                                "job: success, needs: [a,b]",
                                "job: success, needs: [a,b], retries: 1"));
        complete(claim(), true);
        complete(claim(), true);
        complete(claim(), false);
        assertThat(state("tail")).isEqualTo("WAITING");
        db.update("UPDATE job_run SET available_at=now() WHERE attempt=2");
        complete(claim(), true);
        complete(claim(), true);
        assertThat(pipelines.find(id).orElseThrow()).containsEntry("status", "SUCCEEDED");
        assertThat(queue.recent()).hasSize(5);
    }
}
