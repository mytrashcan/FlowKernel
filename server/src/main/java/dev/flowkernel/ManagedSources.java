package dev.flowkernel;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.stream.Collectors;

import javax.crypto.Cipher;

@RestController
@RequestMapping("/api/admin/sources")
class ManagedSources implements SmartInitializingSingleton {
    record Registration(GitSources.Entry source, String username, String token) {
        @Override
        public String toString() {
            return "Registration[redacted]";
        }
    }

    record Change(long generation, String username, String token) {
        @Override
        public String toString() {
            return "Change[redacted]";
        }
    }

    private record Stored(
            GitSources.Entry entry,
            boolean enabled,
            byte[] nonce,
            byte[] ciphertext,
            long generation) {}

    private final GitSources sources;
    private final JdbcTemplate db;
    private final SecretCipher cipher;
    private final Set<String> hosts;
    private final String ca;

    ManagedSources(
            Builds builds,
            JdbcTemplate db,
            @Value("${FLOWKERNEL_MASTER_KEY:}") String hex,
            @Value("${FLOWKERNEL_GIT_HOSTS:github.com}") String hosts,
            @Value("${FLOWKERNEL_GIT_CA_FILE:}") String ca) {
        this.sources = builds.sources();
        this.db = db;
        this.cipher = new SecretCipher(hex);
        this.hosts =
                Arrays.stream(hosts.toLowerCase(Locale.ROOT).split(","))
                        .map(String::strip)
                        .filter(h -> !h.isEmpty())
                        .collect(Collectors.toUnmodifiableSet());
        this.ca = ca;
    }

    private List<Stored> rows(String id) {
        return db.query(
                """
                SELECT id,origin,branch,module_dir,image,enabled,nonce,ciphertext,generation FROM managed_source
                WHERE (?::text IS NULL OR id=?) ORDER BY id
                """,
                (rs, i) ->
                        new Stored(
                                new GitSources.Entry(
                                        rs.getString(1),
                                        rs.getString(2),
                                        rs.getString(3),
                                        rs.getString(4),
                                        rs.getString(5)),
                                rs.getBoolean(6),
                                rs.getBytes(7),
                                rs.getBytes(8),
                                rs.getLong(9)),
                id,
                id);
    }

    private Stored row(String id) {
        return rows(id).stream()
                .findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
    }

    @Override
    public void afterSingletonsInstantiated() {
        for (var stored : rows(null)) attach(stored.entry());
    }

    private void attach(GitSources.Entry entry) {
        validate(entry);
        sources.add(
                entry,
                () -> {
                    var current = row(entry.id());
                    if (!entry.equals(current.entry()) || !current.enabled())
                        throw new ResponseStatusException(HttpStatus.LOCKED);
                    return environment(current);
                });
    }

    private static void validate(GitSources.Entry entry) {
        validateOrigin(entry);
        if (entry.image() == null || entry.image().isEmpty())
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
    }

    private static void validateOrigin(GitSources.Entry entry) {
        try {
            GitSources.validate(entry);
            if (!entry.origin().startsWith("https://") || entry.origin().length() > 512)
                throw new IllegalArgumentException();
            var uri = URI.create(entry.origin());
            if (!uri.getRawPath().matches("(/[A-Za-z0-9_][A-Za-z0-9_.-]*)+")
                    || uri.getRawPath().contains("..")
                    || uri.getPort() > 65535
                    || uri.getPort() == 0) throw new IllegalArgumentException();
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        }
    }

    private String binding(GitSources.Entry entry) {
        return String.join(
                "\0",
                "git-basic-v1",
                entry.id(),
                entry.origin(),
                entry.branch(),
                entry.module(),
                entry.image());
    }

    private Stored credentials(GitSources.Entry entry, String username, String token) {
        if ((username == null || username.isEmpty()) && (token == null || token.isEmpty()))
            return new Stored(entry, true, null, null, 0);
        if (username == null
                || !username.matches("[a-zA-Z0-9_@.+-]{1,128}")
                || token == null
                || !token.matches("[!-~]{8,4096}"))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        if (!cipher.available()) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE);
        var nonce = cipher.nonce();
        byte[] data = (username + ":" + token).getBytes(StandardCharsets.US_ASCII);
        return new Stored(
                entry,
                true,
                nonce,
                cipher.crypt(Cipher.ENCRYPT_MODE, binding(entry), nonce, data),
                0);
    }

    private boolean allowed(GitSources.Entry entry) {
        return hosts.contains(
                URI.create(entry.origin()).getRawAuthority().toLowerCase(Locale.ROOT));
    }

    private Map<String, String> environment(Stored stored) {
        var entry = stored.entry();
        if (!allowed(entry)) throw new ResponseStatusException(HttpStatus.FORBIDDEN);
        var env = new HashMap<String, String>();
        env.put("GIT_ALLOW_PROTOCOL", "https");
        if (!ca.isBlank()) env.put("GIT_SSL_CAINFO", ca);
        if (stored.ciphertext() != null) {
            if (!cipher.available())
                throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE);
            try {
                byte[] data =
                        cipher.crypt(
                                Cipher.DECRYPT_MODE,
                                binding(entry),
                                stored.nonce(),
                                stored.ciphertext());
                // Scope the header to this origin and the lifetime of this Git process.
                env.put("GIT_CONFIG_COUNT", "1");
                env.put("GIT_CONFIG_KEY_0", "http." + entry.origin() + ".extraHeader");
                env.put(
                        "GIT_CONFIG_VALUE_0",
                        "Authorization: Basic " + Base64.getEncoder().encodeToString(data));
            } catch (IllegalArgumentException e) {
                throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE);
            }
        }
        return env;
    }

    private String check(Stored stored) {
        return sources.probe(stored.entry().origin(), stored.entry().branch(), environment(stored));
    }

    record Scan(String origin, String branch, String module, String username, String token) {
        @Override
        public String toString() {
            return "Scan[redacted]";
        }
    }

    @PostMapping("/analyze")
    WorkflowDiscovery.Report analyze(@RequestBody Scan scan) {
        var entry =
                new GitSources.Entry("preview", scan.origin(), scan.branch(), scan.module(), "");
        validateOrigin(entry);
        var auth = credentials(entry, scan.username(), scan.token());
        return sources.analyze(entry, environment(auth));
    }

    @GetMapping
    Map<String, Object> list() {
        var items =
                rows(null).stream()
                        .map(
                                s ->
                                        Map.of(
                                                "source",
                                                s.entry(),
                                                "enabled",
                                                s.enabled(),
                                                "authenticated",
                                                s.ciphertext() != null,
                                                "generation",
                                                s.generation(),
                                                "allowed",
                                                allowed(s.entry())))
                        .toList();
        return Map.of(
                "items",
                items,
                "hosts",
                hosts.stream().sorted().toList(),
                "canEncrypt",
                cipher.available());
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    Map<String, String> register(@RequestBody Registration input, HttpServletRequest request) {
        var entry = input.source();
        validate(entry);
        String id = entry.id();
        request.setAttribute("audit.target", id);
        // Never attach a new remote to a retired ID with grants, secrets or history.
        if (sources.registered(id)
                || db.queryForObject(
                        """
                        SELECT EXISTS(SELECT 1 FROM ci_build WHERE source_id=?
                          UNION ALL SELECT 1 FROM project_grant WHERE source_id=?
                          UNION ALL SELECT 1 FROM project_secret WHERE source_id=?
                          UNION ALL SELECT 1 FROM build_retention WHERE source_id=?)
                        """,
                        Boolean.class,
                        id,
                        id,
                        id,
                        id)) throw new ResponseStatusException(HttpStatus.CONFLICT);
        var stored = credentials(entry, input.username(), input.token());
        String revision = check(stored);
        int count =
                db.update(
                        """
                        INSERT INTO managed_source(id,origin,branch,module_dir,image,nonce,ciphertext) VALUES (?,?,?,?,?,?,?)
                        ON CONFLICT DO NOTHING
                        """,
                        id,
                        entry.origin(),
                        entry.branch(),
                        entry.module(),
                        entry.image(),
                        stored.nonce(),
                        stored.ciphertext());
        if (count == 0) throw new ResponseStatusException(HttpStatus.CONFLICT);
        attach(entry);
        return Map.of("source", id, "revision", revision);
    }

    @PostMapping("/{id}/{action}")
    Map<String, String> change(
            @PathVariable String id, @PathVariable String action, @RequestBody Change input) {
        return sources.exclusive(
                id,
                () -> {
                    Stored stored = row(id);
                    if (stored.generation() != input.generation())
                        throw new ResponseStatusException(HttpStatus.CONFLICT);
                    if (action.equals("check")) return Map.of("revision", check(stored));
                    boolean enabled = stored.enabled();
                    switch (action) {
                        case "pause" -> enabled = false;
                        case "resume" -> {
                            check(stored);
                            enabled = true;
                        }
                        case "rotate" -> {
                            stored = credentials(stored.entry(), input.username(), input.token());
                            if (stored.ciphertext() == null)
                                throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
                            check(stored);
                        }
                        case "forget" -> {
                            stored = new Stored(stored.entry(), false, null, null, 0);
                            enabled = false;
                        }
                        default -> throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
                    }
                    if (db.update(
                                    """
                                    UPDATE managed_source SET enabled=?,nonce=?,ciphertext=?,updated_at=now(),generation=generation+1
                                    WHERE id=? AND generation=?
                                    """,
                                    enabled,
                                    stored.nonce(),
                                    stored.ciphertext(),
                                    id,
                                    input.generation())
                            != 1) throw new ResponseStatusException(HttpStatus.CONFLICT);
                    return Map.of("source", id);
                });
    }
}
