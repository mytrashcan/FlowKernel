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
    @Autowired Schedules schedules;
    @Autowired RunQueue queue;
    @Autowired WorkerRunner runner;
    @Autowired JdbcTemplate db;

    @BeforeEach void reset() {
        assertThat(db.queryForObject("select current_schema()",String.class)).isEqualTo("flowkernel_test");
        db.update("DELETE FROM flowkernel_test.job_run");
        db.update("DELETE FROM flowkernel_test.job_schedule");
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
    @Test void priorityBeforeFifo() {
        long low = queue.submit("slow",0,0).orElseThrow();
        long urgent = queue.submit("inventory",2,0).orElseThrow();
        assertThat(queue.claim().orElseThrow().id()).isEqualTo(urgent);
        assertThat(queue.claim().orElseThrow().id()).isEqualTo(low);
    }

    @Test void delayedRetryIsBoundedAndIdempotent() {
        var failed = new WorkerRunner.Result("FAILED",1,10,"failure");
        long id = queue.submit("failure",2,1).orElseThrow();
        queue.claim();
        queue.finish(id,failed);
        queue.finish(id,failed);
        assertThat(queue.recent()).hasSize(2);
        assertThat(queue.claim()).isEmpty();
        db.update("UPDATE job_run SET available_at=now() WHERE retry_of=?",id);
        var retry = queue.claim().orElseThrow();
        assertThat(queue.find(retry.id()).orElseThrow()).containsEntry("retry_of",id);
        queue.finish(retry.id(),failed);
        assertThat(queue.recent()).hasSize(2);
    }

    @Test void cronUsesSeoulAndRejectsInvalidInput() {
        var now = java.time.Instant.parse("2026-01-01T00:00:00Z");
        assertThat(Schedules.next("0 30 9 * * *",now).toInstant()).isEqualTo(now.plusSeconds(1800));
        Assertions.assertThrows(org.springframework.web.server.ResponseStatusException.class,
            () -> schedules.create("inventory","bad",1,1));
        Assertions.assertThrows(org.springframework.web.server.ResponseStatusException.class,
            () -> queue.submit("success",3,0));
    }

    @Test void concurrentPollsCoalesceMissedRuns() throws Exception {
        long id = schedules.create("inventory","0 0 9 * * *",2,1);
        db.update("UPDATE job_schedule SET next_at=now()-interval '3 days' WHERE id=?",id);
        try (var pool = Executors.newFixedThreadPool(2)) {
            var a=pool.submit(schedules::dispatchDue);
            var b=pool.submit(schedules::dispatchDue);
            a.get();
            b.get();
        }
        assertThat(queue.recent()).hasSize(1);
        assertThat(queue.recent().getFirst()).containsEntry("schedule_id",id);
        schedules.change(id,"pause");
        assertThat(schedules.list().getFirst().get("next_at")).isNull();
        schedules.change(id,"resume");
        assertThat(schedules.list().getFirst().get("next_at")).isNotNull();
        schedules.change(id,"remove");
        assertThat(schedules.list()).isEmpty();
        assertThat(queue.recent()).hasSize(1);
    }
}
