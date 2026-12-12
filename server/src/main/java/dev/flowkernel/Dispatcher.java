package dev.flowkernel;

import java.io.IOException;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
@EnableScheduling
@ConditionalOnProperty(name="flowkernel.dispatch", matchIfMissing=true)
class Dispatcher {
    private final RunQueue queue;
    private final WorkerRunner runner;

    Dispatcher(RunQueue queue, WorkerRunner runner) {
        this.queue = queue;
        this.runner = runner;
    }

    @Scheduled(fixedDelay=15000)
    void recover() { queue.recover(); }

    @Scheduled(fixedDelay=250)
    void tick() {
        queue.claim().ifPresent(run -> {
            WorkerRunner.Result result;
            try {
                result = runner.launch(run.job());
            } catch (IOException e) {
                result = new WorkerRunner.Result("FAILED", null, 0, "Worker unavailable");
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                result = new WorkerRunner.Result("INTERRUPTED", null, 0, "Dispatcher stopped");
            }
            queue.finish(run.id(), result);
        });
    }
}
