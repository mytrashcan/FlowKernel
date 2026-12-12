package dev.flowkernel;

import java.util.concurrent.Executors;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(properties={
    "flowkernel.dispatch=false",
    "spring.flyway.default-schema=flowkernel_test",
    "spring.datasource.hikari.schema=flowkernel_test"
})
class QueueTest {
    @Autowired RunQueue queue;
    @Autowired WorkerRunner runner;
    @Autowired JdbcTemplate db;

    @BeforeEach void reset() {
        assertThat(db.queryForObject("select current_schema()",String.class)).isEqualTo("flowkernel_test");
        db.update("DELETE FROM flowkernel_test.job_run");
    }

    @Test void fifoAndCancellation() {
        assertThat(queue.submit("invalid")).isEmpty();
        long first = queue.submit("inventory").orElseThrow();
        long second = queue.submit("slow").orElseThrow();
        assertThat(queue.claim().orElseThrow().id()).isEqualTo(first);
        assertThat(queue.cancel(first)).isFalse();
        assertThat(queue.cancel(second)).isTrue();
        assertThat(queue.claim()).isEmpty();
    }

    @Test void competingConsumers() throws Exception {
        queue.submit("success");
        try (var pool = Executors.newFixedThreadPool(2)) {
            var a = pool.submit(queue::claim);
            var b = pool.submit(queue::claim);
            assertThat(a.get().isPresent()).isNotEqualTo(b.get().isPresent());
        }
    }

    @Test void interruptedRunIsNotRetried() {
        long id = queue.submit("slow").orElseThrow();
        queue.claim();
        db.update("UPDATE job_run SET started_at=now()-interval '2 minutes' WHERE id=?",id);
        queue.recover();
        assertThat(queue.find(id).orElseThrow()).containsEntry("status","INTERRUPTED");
        assertThat(queue.claim()).isEmpty();
    }

    @Test void workerOutcomes() {
        var dispatcher = new Dispatcher(queue, runner);
        for (String[] pair : new String[][]{{"slow","TIMED_OUT"},{"failure","FAILED"},
                {"success","SUCCEEDED"},{"inventory","SUCCEEDED"}}) {
            long id = queue.submit(pair[0]).orElseThrow();
            dispatcher.tick();
            assertThat(queue.find(id).orElseThrow()).containsEntry("status",pair[1]);
        }
    }
}
