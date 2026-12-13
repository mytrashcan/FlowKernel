package dev.flowkernel;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;

import java.nio.file.*;
import java.time.*;
import java.util.*;

@EnabledIfSystemProperty(named = "flowkernel.benchmark", matches = "true")
@SpringBootTest(
        properties = {
            "flowkernel.dispatch=false",
            "spring.flyway.default-schema=flowkernel_benchmark",
            "spring.datasource.hikari.schema=flowkernel_benchmark"
        })
class WorkerBenchmarkTest {
    @Autowired RunQueue queue;
    @Autowired WorkerPool pool;
    @Autowired ProjectSecrets secrets;
    @Autowired JdbcTemplate db;

    @Test
    void compareBacklogs() throws Exception {
        assertThat(db.queryForObject("select current_schema()", String.class))
                .isEqualTo("flowkernel_benchmark");
        var csv =
                new StringBuilder(
                        "iteration,workers,attempts,success,from_ready_ms,from_first_claim_ms,wait_p95_ms,run_p95_ms,alpha,beta\n");
        for (int iteration = 1; iteration <= 3; iteration++) {
            for (int size : iteration % 2 == 1 ? new int[] {1, 2} : new int[] {2, 1}) {
                db.update("DELETE FROM job_run");
                db.update("DELETE FROM worker_node");
                String token = UUID.randomUUID().toString();
                var dispatcher = new Dispatcher(queue, pool, secrets, 0, token);
                List<Process> workers = new ArrayList<>();
                dispatcher.start();
                try {
                    for (String name : List.of("alpha", "beta").subList(0, size)) {
                        var start =
                                new ProcessBuilder(
                                        System.getenv("FLOWKERNEL_WORKER"), "serve", name);
                        start.environment().remove("SPRING_DATASOURCE_PASSWORD");
                        start.environment()
                                .put("FLOWKERNEL_GRPC", "127.0.0.1:" + dispatcher.port());
                        start.environment().put("FLOWKERNEL_TOKEN", token);
                        start.redirectError(ProcessBuilder.Redirect.DISCARD);
                        workers.add(start.start());
                    }
                    runBatch(20);
                    db.update("DELETE FROM job_run");
                    runBatch(100);
                    var row =
                            db.queryForMap(
                                    """
                                    SELECT count(*) AS attempts,count(*) FILTER (WHERE status='SUCCEEDED') AS success,
                                      round(1000*extract(epoch FROM max(finished_at)-min(available_at)),2) AS from_ready_ms,
                                      round(1000*extract(epoch FROM max(finished_at)-min(started_at)),2) AS from_first_claim_ms,
                                      round((percentile_cont(0.95) WITHIN GROUP
                                        (ORDER BY 1000*extract(epoch FROM started_at-available_at)))::numeric,2) AS wait_p95_ms,
                                      round((percentile_cont(0.95) WITHIN GROUP (ORDER BY elapsed_ms))::numeric,2) AS run_p95_ms,
                                      count(*) FILTER (WHERE worker_name='alpha') AS alpha,
                                      count(*) FILTER (WHERE worker_name='beta') AS beta FROM job_run
                                    """);
                    assertThat(row.get("success")).isEqualTo(100L);
                    if (size == 2) assertThat((Long) row.get("beta")).isPositive();
                    csv.append(iteration).append(',').append(size);
                    row.values().forEach(v -> csv.append(',').append(v));
                    csv.append('\n');
                } finally {
                    for (var worker : workers) worker.destroyForcibly().waitFor();
                    dispatcher.stop();
                }
            }
        }
        Files.writeString(Path.of("target", "worker-benchmark.csv"), csv);
    }

    private void runBatch(int count) throws Exception {
        db.update("INSERT INTO job_run(job) SELECT 'inventory' FROM generate_series(1,?)", count);
        long deadline = System.nanoTime() + Duration.ofSeconds(60).toNanos();
        while (db.queryForObject(
                        "SELECT count(*) FROM job_run WHERE finished_at IS NULL", Long.class)
                > 0) {
            if (System.nanoTime() > deadline) throw new AssertionError("Worker timeout");
            Thread.sleep(40);
        }
    }
}
