package dev.flowkernel;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;
import org.springframework.beans.factory.annotation.Value;

@org.springframework.stereotype.Component
class WorkerRunner {
    private final String worker;
    private final long timeout;

    WorkerRunner(@Value("${flowkernel.worker}") String worker,
                   @Value("${flowkernel.timeout-ms}") long timeout) {
        this.worker = worker;
        this.timeout = timeout;
    }

    record Result(String status, Integer exitCode, long elapsedMs, String output) {}

    Result launch(String scenario) throws IOException, InterruptedException {
        long start = System.nanoTime();
        var process = new ProcessBuilder(worker, scenario).redirectErrorStream(true).start();
        try (var stream = process.getInputStream()) {
            // Built-in scenarios emit only one short line and never spawn children.
            if (!process.waitFor(timeout, TimeUnit.MILLISECONDS)) {
                process.destroyForcibly().waitFor();
                return new Result("TIMED_OUT", null, elapsed(start), "");
            }
            int code = process.exitValue();
            String log = new String(stream.readNBytes(4096), StandardCharsets.UTF_8).strip();
            return new Result(code == 0 ? "SUCCEEDED" : "FAILED", code, elapsed(start), log);
        } finally {
            if (process.isAlive()) process.destroyForcibly();
        }
    }

    private long elapsed(long start) {
        return TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
    }
}
