package dev.flowkernel;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@RestController
class DemoController {
    private final Semaphore slot = new Semaphore(1);
    private final String worker;
    private final long timeout;

    DemoController(@Value("${flowkernel.worker}") String worker,
                   @Value("${flowkernel.timeout-ms}") long timeout) {
        this.worker = worker;
        this.timeout = timeout;
    }

    record Result(UUID id, String status, Integer exitCode, long elapsedMs, String output) {}

    @PostMapping("/api/demo/{scenario}")
    Result execute(@PathVariable String scenario) throws InterruptedException {
        if (!Set.of("success", "failure", "slow").contains(scenario)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        }
        if (!slot.tryAcquire()) {
            throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS);
        }
        try {
            return launch(scenario);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Worker unavailable", e);
        } finally {
            slot.release();
        }
    }

    private Result launch(String scenario) throws IOException, InterruptedException {
        var id = UUID.randomUUID();
        long start = System.nanoTime();
        var process = new ProcessBuilder(worker, scenario).redirectErrorStream(true).start();
        try (var stream = process.getInputStream()) {
            // Built-in scenarios emit only one short line and never spawn children.
            if (!process.waitFor(timeout, TimeUnit.MILLISECONDS)) {
                process.destroyForcibly().waitFor();
                return new Result(id, "TIMED_OUT", null, elapsed(start), "");
            }
            int code = process.exitValue();
            String log = new String(stream.readNBytes(4096), StandardCharsets.UTF_8).strip();
            return new Result(id, code == 0 ? "SUCCEEDED" : "FAILED", code, elapsed(start), log);
        } finally {
            if (process.isAlive()) process.destroyForcibly();
        }
    }

    private long elapsed(long start) {
        return TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
    }
}
