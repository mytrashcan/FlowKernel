package dev.flowkernel;

import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

import tools.jackson.databind.json.JsonMapper;

import java.io.IOException;
import java.net.URI;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.*;

/** Only the server operator can set Git origins, refs and module paths. */
final class GitSources {
    static final String LOCAL = "flowkernel";

    record Source(String id, String branch, String module, String image) {}

    record Entry(String id, String origin, String branch, String module, String image) {}

    private record Remote(
            Source source,
            String origin,
            ReentrantLock lock,
            Supplier<Map<String, String>> environment) {}

    private final Path repository, cache;
    private final Map<String, Remote> entries = new LinkedHashMap<>();

    GitSources(Path repository, Path storage, String config) {
        this.repository = repository;
        cache = storage.resolve(".git-cache");
        entries.put(
                LOCAL,
                new Remote(
                        new Source(LOCAL, "main", "worker", ""), "", new ReentrantLock(), Map::of));
        if (config.isBlank()) return;
        Entry[] configured;
        try {
            configured =
                    JsonMapper.builder()
                            .build()
                            .readValue(Files.readAllBytes(Path.of(config)), Entry[].class);
        } catch (RuntimeException | IOException e) {
            throw new IllegalArgumentException("Cannot read FLOWKERNEL_SOURCES");
        }
        if (configured == null) throw new IllegalArgumentException("Expected a Git source list");
        for (Entry entry : configured) {
            add(entry, Map::of);
        }
    }

    static Source validate(Entry entry) {
        if (entry == null) throw new IllegalArgumentException("Missing Git source");
        String id = entry.id(), branch = entry.branch(), module = entry.module();
        String image = Objects.requireNonNullElse(entry.image(), "");
        if (!image.isEmpty()
                && (image.length() > 255
                        || !image.matches("[a-z0-9][a-z0-9._/:-]*(@sha256:[a-f0-9]{64})?")))
            throw new IllegalArgumentException("Invalid build image");
        if (id == null
                || !id.matches("[a-z][a-z0-9_-]{0,39}")
                || !validPath(branch)
                || !(".".equals(module) || validPath(module))
                || !validOrigin(entry.origin()))
            throw new IllegalArgumentException("Invalid Git source");
        return new Source(id, branch, module, image);
    }

    synchronized void add(Entry entry, Supplier<Map<String, String>> environment) {
        Source source = validate(entry);
        if (entries.putIfAbsent(
                        source.id(),
                        new Remote(source, entry.origin(), new ReentrantLock(), environment))
                != null) throw new IllegalArgumentException("Duplicate Git source ID");
    }

    synchronized boolean registered(String id) {
        return entries.containsKey(id);
    }

    <T> T exclusive(String id, Supplier<T> action) {
        var lock = find(id).lock();
        if (!lock.tryLock())
            throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "Source busy");
        try {
            return action.get();
        } finally {
            lock.unlock();
        }
    }

    static boolean validPath(String value) {
        return value != null
                && value.length() <= 160
                && !value.contains("..")
                && !value.endsWith(".")
                && !value.endsWith(".lock")
                && !value.contains(".lock/")
                && value.matches("[A-Za-z0-9_][A-Za-z0-9_.-]*(/[A-Za-z0-9_][A-Za-z0-9_.-]*)*");
    }

    private static boolean validOrigin(String origin) {
        if (origin == null || origin.isBlank() || origin.chars().anyMatch(Character::isISOControl))
            return false;
        try {
            if (!origin.startsWith("https://")) return Path.of(origin).isAbsolute();
            URI uri = URI.create(origin);
            return uri.getHost() != null
                    && uri.getUserInfo() == null
                    && uri.getRawQuery() == null
                    && uri.getFragment() == null
                    && uri.getPath().length() > 1;
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    synchronized List<Source> list() {
        return entries.values().stream().map(Remote::source).toList();
    }

    private synchronized Remote find(String id) {
        var entry = entries.get(id);
        if (entry == null)
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Unknown Git source");
        return entry;
    }

    String binding(String id) {
        Remote entry = find(id);
        Source s = entry.source();
        return String.join("\0", id, entry.origin(), s.branch(), s.module(), s.image());
    }

    Source source(String id) {
        return find(id).source();
    }

    String head(String id) {
        Remote remote = find(id);
        if (LOCAL.equals(id))
            return sha(git(repository, "rev-parse", "--verify", "refs/heads/main^{commit}"));
        return exclusive(
                id,
                () -> probe(remote.origin(), remote.source().branch(), remote.environment().get()));
    }

    String probe(String origin, String branch, Map<String, String> environment) {
        String ref = "refs/heads/" + branch;
        String result =
                git(repository, environment, "ls-remote", "--exit-code", "--refs", origin, ref);
        if (!result.endsWith("\t" + ref)) throw unavailable();
        return sha(result.substring(0, result.indexOf('\t')));
    }

    // Fetch outside the DB transaction. Never enqueue a different revision from the one reviewed.
    long pin(String id, String expected, ToLongFunction<Source> enqueue) {
        return exclusive(
                id, () -> enqueue.applyAsLong(checkout(id, expected, source(id).branch(), true)));
    }

    long pinBranch(String id, String branch, String expected, ToLongFunction<Source> enqueue) {
        if (!validPath(branch)) throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        return exclusive(id, () -> enqueue.applyAsLong(checkout(id, expected, branch, true)));
    }

    // Inspect only tracked entries. A check must not pin a build ref or enqueue work.
    String preflight(String id, String expected) {
        return exclusive(
                id,
                () -> {
                    Source source = checkout(id, expected, source(id).branch(), false);
                    Path dir = LOCAL.equals(id) ? repository : cache.resolve("repo-" + id + ".git");
                    String prefix = "";
                    if (!source.module().equals(".")) {
                        if (!treeEntry(dir, expected, source.module()).startsWith("040000 tree "))
                            return "MODULE_MISSING";
                        prefix = source.module() + "/";
                    }
                    String workflow = treeEntry(dir, expected, prefix + ".flowkernel.yml");
                    boolean docker = !source.image().isEmpty();
                    if (!docker && !workflow.isEmpty()) return "IMAGE_REQUIRED";
                    String entry = docker ? workflow : treeEntry(dir, expected, prefix + "go.mod");
                    if (entry.isEmpty()) return docker ? "WORKFLOW_MISSING" : "GO_MODULE_MISSING";
                    if (!entry.startsWith("100644 blob ") && !entry.startsWith("100755 blob "))
                        return "NOT_REGULAR";
                    if (docker) {
                        long size = Long.parseLong(entry.split("\\s+")[3]);
                        if (size == 0 || size > 16384) return "WORKFLOW_SIZE";
                    }
                    return "FOUND";
                });
    }

    private static String treeEntry(Path dir, String revision, String path) {
        return git(dir, "ls-tree", "-l", revision, "--", ":(literal)" + path);
    }

    private Source checkout(String id, String expected, String branch, boolean pin) {
        Remote remote = find(id);
        if (expected == null || !expected.matches("[0-9a-f]{40}"))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid commit");
        if (LOCAL.equals(id)) {
            if (!branch.equals("main") || !head(id).equals(expected)) throw changed();
            return remote.source();
        }
        var environment = remote.environment().get();
        try {
            Path dir = Files.createDirectories(cache.resolve("repo-" + id + ".git"));
            if (!Files.exists(dir.resolve("HEAD"))) git(dir, "init", "--bare", "--quiet");
            git(
                    dir,
                    environment,
                    "fetch",
                    "--quiet",
                    "--no-tags",
                    "--no-auto-maintenance",
                    "--depth=1",
                    remote.origin(),
                    "refs/heads/" + branch);
            String actual = sha(git(dir, "rev-parse", "--verify", "FETCH_HEAD^{commit}"));
            if (!actual.equals(expected)) throw changed();
            if (pin) git(dir, "update-ref", "refs/flowkernel/" + actual, actual);
            var s = remote.source();
            return new Source(id, branch, s.module(), s.image());
        } catch (IOException e) {
            throw unavailable();
        }
    }

    private final java.util.concurrent.Semaphore scans = new java.util.concurrent.Semaphore(2);

    WorkflowDiscovery.Report analyze(Entry entry, Map<String, String> environment) {
        if (!scans.tryAcquire()) throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS);
        try {
            Path dir = Files.createTempDirectory("flowkernel-discovery-");
            try {
                git(dir, "init", "--bare", "--quiet");
                git(
                        dir,
                        environment,
                        "fetch",
                        "--quiet",
                        "--no-tags",
                        "--no-auto-maintenance",
                        "--depth=1",
                        entry.origin(),
                        "refs/heads/" + entry.branch());
                String revision = sha(git(dir, "rev-parse", "--verify", "FETCH_HEAD^{commit}"));
                String tree =
                        runGit(
                                dir,
                                Map.of(),
                                2 * 1024 * 1024,
                                "ls-tree",
                                "-r",
                                "-t",
                                "-z",
                                revision,
                                "--",
                                entry.module());
                return WorkflowDiscovery.analyze(
                        revision,
                        entry.module(),
                        tree,
                        blob -> runGit(dir, Map.of(), 65536, "cat-file", "blob", blob));
            } finally {
                deleteScan(dir);
            }
        } catch (IOException failure) {
            throw unavailable();
        } finally {
            scans.release();
        }
    }

    private static void deleteScan(Path dir) throws IOException {
        // Git marks object files read-only on Windows. Clear only files in this private bare repo.
        if (System.getProperty("os.name").startsWith("Windows")) {
            try (var paths = Files.walk(dir)) {
                for (Path file : (Iterable<Path>) paths::iterator) {
                    if (Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS))
                        Files.setAttribute(file, "dos:readonly", false, LinkOption.NOFOLLOW_LINKS);
                }
            }
        }
        org.springframework.util.FileSystemUtils.deleteRecursively(dir);
    }

    private static String sha(String value) {
        if (!value.matches("[0-9a-f]{40}")) throw unavailable();
        return value;
    }

    private static ResponseStatusException changed() {
        return new ResponseStatusException(HttpStatus.CONFLICT, "Branch changed");
    }

    private static ResponseStatusException unavailable() {
        return new ResponseStatusException(
                HttpStatus.SERVICE_UNAVAILABLE, "Git source unavailable");
    }

    private static String git(Path dir, String... args) {
        return git(dir, Map.of(), args);
    }

    private static String git(Path dir, Map<String, String> environment, String... args) {
        return runGit(dir, environment, 512, args).strip();
    }

    private static String runGit(
            Path dir, Map<String, String> environment, int limit, String... args) {
        var command =
                new ArrayList<>(
                        List.of(
                                "git",
                                "-C",
                                dir.toString(),
                                "-c",
                                "credential.helper=",
                                "-c",
                                "http.sslVerify=true",
                                "-c",
                                "http.followRedirects=false",
                                "-c",
                                "fetch.recurseSubmodules=false"));
        Collections.addAll(command, args);
        var builder = new ProcessBuilder(command).redirectError(ProcessBuilder.Redirect.DISCARD);
        var env = builder.environment();
        env.keySet()
                .removeIf(
                        k ->
                                k.startsWith("FLOWKERNEL_")
                                        || k.startsWith("SPRING_")
                                        || k.startsWith("GIT_"));
        env.put("GIT_ALLOW_PROTOCOL", "file:https");
        env.put("GIT_TERMINAL_PROMPT", "0");
        env.put("GIT_CONFIG_NOSYSTEM", "1");
        env.put(
                "GIT_CONFIG_GLOBAL",
                System.getProperty("os.name").startsWith("Windows") ? "NUL" : "/dev/null");
        env.putAll(environment);
        Process process = null;
        try {
            process = builder.start();
            process.getOutputStream().close();
            // Drain stdout concurrently so a large tree cannot block Git on a full pipe.
            var output = process.getInputStream();
            var read =
                    new java.util.concurrent.FutureTask<byte[]>(
                            () -> {
                                try (output) {
                                    return output.readNBytes(limit + 1);
                                }
                            });
            Thread.startVirtualThread(read);
            byte[] data = read.get(30, TimeUnit.SECONDS);
            if (data.length > limit) throw new ResponseStatusException(HttpStatus.valueOf(413));
            if (process.waitFor(30, TimeUnit.SECONDS) && process.exitValue() == 0)
                return new String(data, java.nio.charset.StandardCharsets.UTF_8);
        } catch (java.util.concurrent.TimeoutException
                | java.util.concurrent.ExecutionException failure) {
            throw unavailable();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (IOException ignored) {
        } finally {
            if (process != null && process.isAlive()) {
                process.descendants().forEach(ProcessHandle::destroyForcibly);
                process.destroyForcibly();
            }
        }
        throw unavailable();
    }
}
