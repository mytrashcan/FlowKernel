package dev.flowkernel;

import static java.nio.file.LinkOption.NOFOLLOW_LINKS;
import static java.nio.file.StandardCopyOption.*;

import tools.jackson.databind.json.JsonMapper;

import java.io.*;
import java.net.URI;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.time.Duration;
import java.util.*;

/** Deployment destinations are host configuration. No request can supply a path or a URL. */
final class DeploymentTargets {
    record Config(
            String source, String environment, String file, String health, RemoteTarget remote) {}

    record Target(String source, String environment, Path file, URI health, RemoteTarget remote) {
        String hash() {
            return HexFormat.of()
                    .formatHex(
                            digest().digest(
                                            (source
                                                            + "\0"
                                                            + environment
                                                            + "\0"
                                                            + file
                                                            + "\0"
                                                            + health
                                                            + (remote == null ? "" : "\0" + remote))
                                                    .getBytes(StandardCharsets.UTF_8)));
        }

        Path backup(long id) {
            return file.resolveSibling(".flowkernel-" + id + ".previous");
        }

        Path candidate(long id) {
            return file.resolveSibling(".flowkernel-" + id + ".candidate");
        }

        void verifyParent() throws IOException {
            if (!file.getParent().toRealPath().equals(file.getParent()))
                throw new IOException("Deployment directory changed");
        }

        void stage(long id, InputStream data, String sha, String previous) throws IOException {
            verifyParent();
            if (previous == null) {
                if (!Files.notExists(file, NOFOLLOW_LINKS))
                    throw new IOException("Destination occupied");
            } else {
                verify(file, previous);
                Files.copy(file, backup(id), NOFOLLOW_LINKS);
                verify(backup(id), previous);
            }
            Files.copy(data, candidate(id));
            verify(candidate(id), sha);
        }

        void publish(long id, String sha, String previous) throws IOException {
            Files.move(candidate(id), file, ATOMIC_MOVE, REPLACE_EXISTING);
            if (remote != null) {
                verify(file, sha);
                remote.send(id, false, sha, previous, file);
            }
        }

        void check(String sha) throws IOException {
            verify(file, sha);
            for (int attempt = 0; ; attempt++) {
                try {
                    probe(sha);
                    return;
                } catch (IOException failure) {
                    if (remote == null || attempt >= 9) throw failure;
                    try {
                        Thread.sleep(500);
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        throw new IOException(interrupted);
                    }
                }
            }
        }

        private void probe(String sha) throws IOException {
            try {
                var request =
                        HttpRequest.newBuilder(health)
                                .timeout(Duration.ofSeconds(5))
                                .header("Cache-Control", "no-cache")
                                .GET()
                                .build();
                var result = CLIENT.send(request, HttpResponse.BodyHandlers.discarding());
                if (result.statusCode() / 100 != 2
                        || !result.headers()
                                .firstValue("X-FlowKernel-SHA256")
                                .orElse(remote == null ? sha : "")
                                .equals(sha)) throw new IOException("Health check failed");
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IOException("Health check interrupted", e);
            }
        }

        void restore(long id, String sha, String previous) throws IOException {
            verifyParent();
            if (previous == null) {
                if (remote != null) remote.send(id, true, sha, null, file);
                Files.deleteIfExists(file);
            } else {
                if (Files.exists(backup(id), NOFOLLOW_LINKS)) {
                    verify(backup(id), previous);
                    Files.move(backup(id), file, ATOMIC_MOVE, REPLACE_EXISTING);
                }
                if (remote != null) {
                    verify(file, previous);
                    remote.send(id, true, sha, previous, file);
                }
                check(previous);
            }
        }

        void clean(long id) {
            try {
                verifyParent();
                Files.deleteIfExists(candidate(id));
                Files.deleteIfExists(backup(id));
            } catch (IOException e) {
                System.getLogger("deploy")
                        .log(
                                System.Logger.Level.WARNING,
                                "Check staging files for deployment " + id);
            }
        }
    }

    private static final HttpClient CLIENT =
            HttpClient.newBuilder()
                    .connectTimeout(Duration.ofSeconds(2))
                    .followRedirects(HttpClient.Redirect.NEVER)
                    .build();
    private final List<Target> entries = new ArrayList<>();

    DeploymentTargets(String config) throws IOException {
        if (config.isBlank()) return;
        var slots = new HashSet<String>();
        var files = new HashSet<Path>();
        for (var c :
                JsonMapper.builder()
                        .build()
                        .readValue(Files.readAllBytes(Path.of(config)), Config[].class)) {
            var path = Path.of(c.file()).normalize();
            var uri = URI.create(c.health());
            if (!c.source().matches("[a-z][a-z0-9_-]{0,39}")
                    || !Set.of("development", "staging", "production").contains(c.environment())
                    || !path.isAbsolute()
                    || path.getParent() == null
                    || path.getFileName().toString().startsWith(".flowkernel-")
                    || !files.add(path)
                    || find(c.source(), c.environment()).isPresent()
                    || uri.getHost() == null
                    || uri.getUserInfo() != null
                    || uri.getFragment() != null
                    || !Set.of("http", "https").contains(uri.getScheme()))
                throw new IllegalArgumentException("Invalid deployment target");
            var remote = c.remote();
            if (remote != null) {
                remote.validate();
                if (!slots.add(remote.host() + ":" + remote.port() + "/" + remote.slot()))
                    throw new IllegalArgumentException("Duplicate remote slot");
            }
            var target = new Target(c.source(), c.environment(), path, uri, remote);
            target.verifyParent();
            entries.add(target);
        }
    }

    List<String> environments(String source) {
        return entries.stream()
                .filter(t -> t.source.equals(source))
                .map(Target::environment)
                .toList();
    }

    Optional<Target> find(String source, String environment) {
        return entries.stream()
                .filter(t -> t.source.equals(source) && t.environment.equals(environment))
                .findFirst();
    }

    private static MessageDigest digest() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    static void verify(Path path, String expected) throws IOException {
        if (!Files.isRegularFile(path, NOFOLLOW_LINKS)) throw new IOException("Missing release");
        var hash = digest();
        try (var in = new DigestInputStream(Files.newInputStream(path, NOFOLLOW_LINKS), hash)) {
            in.transferTo(OutputStream.nullOutputStream());
        }
        if (!HexFormat.of().formatHex(hash.digest()).equals(expected))
            throw new IOException("Release changed");
    }
}
