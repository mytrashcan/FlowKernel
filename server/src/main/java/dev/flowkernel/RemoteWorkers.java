package dev.flowkernel;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;

@Component
final class RemoteWorkers {
    record Entry(
            String name,
            String platform,
            String tokenSha256,
            List<String> sources,
            Boolean requireTls) {
        Entry {
            requireTls = Boolean.TRUE.equals(requireTls);
        }
    }

    private final Map<String, Entry> entries = new TreeMap<>();

    RemoteWorkers(@Value("${FLOWKERNEL_REMOTE_WORKERS:}") String file) {
        if (file.isBlank()) return;
        try {
            var hashes = new HashSet<String>();
            var mapper =
                    JsonMapper.builder()
                            .enable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
                            .enable(DeserializationFeature.FAIL_ON_READING_DUP_TREE_KEY)
                            .build();
            var array = mapper.readTree(Files.readAllBytes(Path.of(file)));
            if (!array.isArray()) throw new IllegalArgumentException();
            for (var row : array) {
                if (row.has("requireTls") && !row.get("requireTls").isBoolean())
                    throw new IllegalArgumentException();
                var e = mapper.treeToValue(row, Entry.class);
                if (!e.name().matches("[a-zA-Z0-9_-]{1,48}")
                        || Set.of("alpha", "beta").contains(e.name())
                        || !e.platform().matches("[a-z0-9]+/[a-z0-9]+")
                        || !e.tokenSha256().matches("[0-9a-f]{64}")
                        || !hashes.add(e.tokenSha256())
                        || entries.put(e.name(), e) != null
                        || e.sources().isEmpty()
                        || e.sources().stream().anyMatch(s -> !s.matches("[a-z][a-z0-9_-]{0,39}")))
                    throw new IllegalArgumentException();
            }
        } catch (Exception ex) {
            throw new IllegalArgumentException("Invalid FLOWKERNEL_REMOTE_WORKERS configuration");
        }
    }

    Entry authenticate(String token) {
        try {
            var hash =
                    MessageDigest.getInstance("SHA-256")
                            .digest(token.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            for (var e : entries.values())
                if (MessageDigest.isEqual(hash, HexFormat.of().parseHex(e.tokenSha256()))) return e;
            return null;
        } catch (java.security.NoSuchAlgorithmException ex) {
            throw new IllegalStateException(ex);
        }
    }

    record Target(String name, String platform, boolean retry) {}

    Target select(String source, Map<String, String> request) {
        String retry = request.getOrDefault("retryOnDisconnect", "false");
        if (!"true".equals(retry) && !"false".equals(retry))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        if (request.containsKey("platform")) {
            String platform = request.get("platform");
            if (request.containsKey("worker")
                    || entries.values().stream()
                            .noneMatch(
                                    e ->
                                            e.platform().equals(platform)
                                                    && e.sources().contains(source)))
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
            return new Target(null, platform, Boolean.parseBoolean(retry));
        }
        if (Boolean.parseBoolean(retry)) throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        if (!request.containsKey("worker")) return null;
        if (request.get("worker") == null)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        var entry = target(request.get("worker"), source);
        return new Target(entry.name(), entry.platform(), false);
    }

    // Both identifiers exclude colons. Use only current grants for the requested platform.
    String[] poolGrants(String platform) {
        return entries.values().stream()
                .filter(entry -> entry.platform().equals(platform))
                .flatMap(
                        entry ->
                                entry.sources().stream().map(source -> entry.name() + ":" + source))
                .toArray(String[]::new);
    }

    boolean usesTls() {
        return entries.values().stream().anyMatch(Entry::requireTls);
    }

    boolean requiresTls(String name) {
        return configured(name) && entries.get(name).requireTls();
    }

    boolean enabled() {
        return !entries.isEmpty();
    }

    boolean configured(String name) {
        return entries.containsKey(name);
    }

    Entry target(String name, String source) {
        Entry e = entries.get(name);
        if (e == null || !e.sources().contains(source))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        return e;
    }

    List<Map<String, String>> targets(String source) {
        return entries.values().stream()
                .filter(e -> e.sources().contains(source))
                .map(e -> Map.of("name", e.name(), "platform", e.platform()))
                .toList();
    }
}
