package dev.flowkernel;

import io.micrometer.core.instrument.*;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.web.bind.annotation.*;

import java.util.*;

@RestController
class OperationsController {
    private final Operations operations;
    private volatile Operations.Snapshot latest;

    OperationsController(Operations operations, MeterRegistry registry) {
        this.operations = operations;
        for (String key : List.of("ready", "delayed", "blocked", "running")) {
            Gauge.builder("flowkernel.queue.jobs", this, c -> c.value("queue", key))
                    .tag("state", key)
                    .register(registry);
        }
        for (String key : List.of("online", "registered")) {
            Gauge.builder("flowkernel.workers", this, c -> c.value("workers", key))
                    .tag("state", key)
                    .register(registry);
        }
        for (String key : List.of("succeeded", "failed")) {
            Gauge.builder("flowkernel.attempts.hour", this, c -> c.value("hour", key))
                    .tag("outcome", key)
                    .register(registry);
        }
        Gauge.builder(
                        "flowkernel.queue.oldest.seconds",
                        this,
                        c -> c.value("queue", "oldest_seconds"))
                .register(registry);
        Gauge.builder(
                        "flowkernel.wait.p95.seconds",
                        this,
                        c -> c.value("hour", "wait_p95_ms") / 1000)
                .register(registry);
        Gauge.builder("flowkernel.run.p95.seconds", this, c -> c.value("hour", "run_p95_ms") / 1000)
                .register(registry);
        Gauge.builder(
                        "flowkernel.snapshot.timestamp.seconds",
                        this,
                        c -> c.latest == null ? 0 : c.latest.recordedAt().getEpochSecond())
                .register(registry);
    }

    private double value(String section, String key) {
        var sample = latest;
        if (sample == null) return Double.NaN;
        var fields =
                switch (section) {
                    case "queue" -> sample.queue();
                    case "workers" -> sample.workers();
                    default -> sample.hour();
                };
        return fields.get(key) instanceof Number n ? n.doubleValue() : Double.NaN;
    }

    @Scheduled(fixedDelay = 5000)
    void refresh() {
        latest = operations.snapshot();
    }

    @GetMapping("/api/operations")
    Operations.Snapshot overview() {
        var sample = latest;
        if (sample == null
                || sample.recordedAt().isBefore(java.time.Instant.now().minusSeconds(15)))
            return operations.snapshot();
        return sample;
    }
}
