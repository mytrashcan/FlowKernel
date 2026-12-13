package dev.flowkernel;

import org.springframework.security.core.Authentication;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.Base64;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Shares status reads across viewers while each stream retains its own byte offset and access
 * checks.
 */
final class BuildLogStream {
    private final Builds builds;
    private final ProjectAccess projects;

    BuildLogStream(Builds builds, ProjectAccess projects) {
        this.builds = builds;
        this.projects = projects;
    }

    private final ConcurrentHashMap<Long, StatusPoll> polls = new ConcurrentHashMap<>();

    // Only active subscriptions share a poll. Never cache access decisions.
    private static final class StatusPoll {
        int readers;
        private String status;
        private long updated;

        synchronized String read(Builds builds, long id) {
            if (status == null || (active(status) && System.nanoTime() - updated >= 250_000_000L)) {
                status = builds.status(id);
                updated = System.nanoTime();
            }
            return status;
        }
    }

    private static boolean active(String status) {
        return "QUEUED".equals(status) || "RUNNING".equals(status);
    }

    SseEmitter subscribe(Authentication auth, long id, int offset) {
        var poll =
                polls.compute(
                        id,
                        (key, current) -> {
                            if (current == null) current = new StatusPoll();
                            current.readers++;
                            return current;
                        });
        try {
            poll.read(builds, id);
            var emitter = new SseEmitter(210000L);
            var thread =
                    Thread.ofVirtual().unstarted(() -> stream(auth, id, offset, poll, emitter));
            emitter.onCompletion(thread::interrupt);
            emitter.onTimeout(thread::interrupt);
            emitter.onError(error -> thread.interrupt());
            thread.start();
            return emitter;
        } catch (RuntimeException | Error e) {
            release(id);
            throw e;
        }
    }

    private void stream(
            Authentication auth, long id, int offset, StatusPoll poll, SseEmitter emitter) {
        try {
            tail(auth, id, offset, poll, emitter);
            emitter.complete();
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        } catch (Exception e) {
            emitter.completeWithError(e);
        } finally {
            release(id);
        }
    }

    private void release(long id) {
        polls.computeIfPresent(id, (key, poll) -> --poll.readers == 0 ? null : poll);
    }

    private void tail(Authentication auth, long id, int cursor, StatusPoll poll, SseEmitter emitter)
            throws IOException, InterruptedException {
        Path path = builds.logs(id);
        byte[] chunk = new byte[8192];
        RandomAccessFile file = null;
        try {
            for (int i = 0; i < 800; i++) {
                if (i % 4 == 0 && !projects.valid(auth)) return;
                String status = poll.read(builds, id);
                if (file == null && Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)) {
                    file = new RandomAccessFile(path.toFile(), "r");
                    file.seek(cursor);
                }
                int n;
                while (file != null && (n = file.read(chunk)) > 0) {
                    cursor += n;
                    emitter.send(
                            SseEmitter.event()
                                    .name("chunk")
                                    .id(Integer.toString(cursor))
                                    .data(
                                            Base64.getEncoder()
                                                    .encodeToString(Arrays.copyOf(chunk, n))));
                }
                if (!active(status)) {
                    emitter.send(SseEmitter.event().name("end").data(status));
                    return;
                }
                if (i % 32 == 0) emitter.send(SseEmitter.event().comment("keepalive"));
                Thread.sleep(250);
            }
        } finally {
            if (file != null) file.close();
        }
    }
}
