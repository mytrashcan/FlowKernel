package dev.flowkernel;

import jakarta.servlet.http.HttpServletResponse;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.*;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import tools.jackson.databind.json.JsonMapper;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

@RestController
@RequestMapping("/api/builds")
class BuildController {
    private final Builds builds;
    private final String secret;
    private final String repository;

    private final ProjectAccess projects;
    private final RemoteWorkers remotes;

    BuildController(Builds builds, ProjectAccess projects, String secret, String repository) {
        this(builds, projects, secret, repository, new RemoteWorkers(""));
    }

    @org.springframework.beans.factory.annotation.Autowired
    BuildController(
            Builds builds,
            ProjectAccess projects,
            @Value("${FLOWKERNEL_WEBHOOK_SECRET:}") String secret,
            @Value("${FLOWKERNEL_GITHUB_REPO:}") String repository,
            RemoteWorkers remotes) {
        this.remotes = remotes;
        this.builds = builds;
        this.projects = projects;
        this.secret = secret;
        this.repository = repository;
    }

    @GetMapping
    List<Map<String, Object>> recent(
            Authentication auth, @RequestParam(required = false) String source) {
        var scope = projects.scope(auth);
        if (source != null) scope.require(source, false);
        return builds.recent(source, scope);
    }

    @GetMapping("/sources")
    List<Map<String, Object>> sources(Authentication auth) {
        var scope = projects.scope(auth);
        return builds.sources().list().stream()
                .filter(s -> scope.reads(s.id()))
                .map(
                        s ->
                                Map.<String, Object>of(
                                        "id",
                                        s.id(),
                                        "branch",
                                        s.branch(),
                                        "module",
                                        s.module(),
                                        "image",
                                        s.image(),
                                        "writable",
                                        scope.writes(s.id()),
                                        "targets",
                                        scope.writes(s.id()) ? remotes.targets(s.id()) : List.of()))
                .toList();
    }

    @GetMapping("/source")
    Map<String, String> source(
            Authentication auth, @RequestParam(defaultValue = GitSources.LOCAL) String source) {
        projects.scope(auth).require(source, false);
        var info = builds.sources().source(source);
        return Map.of(
                "source",
                source,
                "ref",
                info.branch(),
                "module",
                info.module(),
                "image",
                info.image(),
                "revision",
                builds.sources().head(source));
    }

    @PostMapping(consumes = MediaType.APPLICATION_JSON_VALUE)
    @ResponseStatus(HttpStatus.ACCEPTED)
    Map<String, Long> submit(Authentication auth, @RequestBody Map<String, String> body) {
        String source = body.getOrDefault("source", GitSources.LOCAL);
        projects.scope(auth).require(source, true);
        var target = remotes.select(source, body);
        return Map.of("id", builds.submitManual(source, body.get("revision"), target));
    }

    @PostMapping(value = "/github", consumes = MediaType.APPLICATION_JSON_VALUE)
    @ResponseStatus(HttpStatus.ACCEPTED)
    Map<String, Long> github(
            @RequestHeader("X-GitHub-Event") String event,
            @RequestHeader("X-GitHub-Delivery") UUID delivery,
            @RequestHeader("X-Hub-Signature-256") String signature,
            @RequestBody byte[] payload)
            throws GeneralSecurityException {
        if (secret.length() < 32 || repository.isBlank())
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        var mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        String expected = "sha256=" + HexFormat.of().formatHex(mac.doFinal(payload));
        if (!MessageDigest.isEqual(
                expected.getBytes(StandardCharsets.UTF_8),
                signature.getBytes(StandardCharsets.UTF_8)))
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED);
        if (!event.equals("push")) throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        var root = JsonMapper.shared().readTree(payload);
        if (!repository.equals(root.path("repository").path("full_name").asString(""))
                || !"refs/heads/main".equals(root.path("ref").asString("")))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN);
        return Map.of("id", builds.submit(root.path("after").asString(""), delivery));
    }

    record Step(String id, String name, List<String> needs, String status, long elapsedMs) {}

    @GetMapping("/{id}/steps")
    List<Step> steps(Authentication auth, @PathVariable long id) throws IOException {
        projects.requireRun(auth, id, false);
        String runStatus = builds.status(id);
        Path path = builds.logs(id).resolveSibling("steps.json");
        if (!Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)) return List.of();
        if (Files.size(path) > 65536) throw new ResponseStatusException(HttpStatus.CONFLICT);
        var states = JsonMapper.shared().readValue(Files.readAllBytes(path), Step[].class);
        if (states.length > 24) throw new ResponseStatusException(HttpStatus.CONFLICT);
        boolean ended = !Set.of("RUNNING", "QUEUED").contains(runStatus);
        return Arrays.stream(states)
                .map(
                        step -> {
                            if (!ended || !Set.of("WAITING", "RUNNING").contains(step.status()))
                                return step;
                            // A worker may die before it can flush its final snapshot.
                            return new Step(
                                    step.id(),
                                    step.name(),
                                    step.needs(),
                                    step.status().equals("RUNNING") ? "INTERRUPTED" : "SKIPPED",
                                    step.elapsedMs());
                        })
                .toList();
    }

    private final ConcurrentHashMap<Long, StatusPoll> polls = new ConcurrentHashMap<>();

    // Only active subscriptions share a poll. Never cache access decisions.
    static final class StatusPoll {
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

    @GetMapping(value = "/{id}/events", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    SseEmitter stream(
            Authentication auth,
            @PathVariable long id,
            @RequestHeader(value = "Last-Event-ID", defaultValue = "0") int offset) {
        projects.requireRun(auth, id, false);
        builds.requireLog(id);
        if (offset < 0 || offset > 530000)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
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
                    Thread.ofVirtual()
                            .unstarted(
                                    () -> {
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
                                    });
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

    @GetMapping("/{id}/artifact")
    void download(Authentication auth, @PathVariable long id, HttpServletResponse response)
            throws IOException, NoSuchAlgorithmException {
        projects.requireRun(auth, id, false);
        builds.artifact(
                id,
                (input, size) -> {
                    response.setContentType(MediaType.APPLICATION_OCTET_STREAM_VALUE);
                    response.setHeader(
                            HttpHeaders.CONTENT_DISPOSITION,
                            "attachment; filename=" + builds.filename(id));
                    response.setContentLengthLong(size);
                    input.transferTo(response.getOutputStream());
                });
    }
}
