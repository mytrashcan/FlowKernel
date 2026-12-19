package dev.flowkernel;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.io.*;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.util.*;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

@RestController
class GitHubHooks {
    record Hook(
            String source,
            String repository,
            List<String> push,
            List<String> pullRequestBases,
            List<String> trustedHeads,
            String secret,
            String statusToken,
            String api,
            Boolean cancelPrevious,
            String platform,
            Boolean retryLostLease) {
        Hook {
            if (cancelPrevious == null) cancelPrevious = false;
            if (retryLostLease == null) retryLostLease = false;
        }

        @Override
        public String toString() {
            return "Hook[redacted]";
        }

        boolean reports() {
            return statusToken != null && !statusToken.isBlank();
        }

        String endpoint() {
            return api == null ? "https://api.github.com" : api;
        }

        boolean allows(String branch, String base) {
            if (base == null) return matches(push, branch);
            return matches(pullRequestBases, base) && matches(trustedHeads, branch);
        }

        private static boolean matches(List<String> patterns, String branch) {
            return patterns != null
                    && patterns.stream()
                            .anyMatch(
                                    p ->
                                            p.endsWith("/*")
                                                    ? branch.startsWith(
                                                            p.substring(0, p.length() - 1))
                                                    : branch.equals(p));
        }

        void validate() {
            URI uri = URI.create(endpoint());
            if (source == null
                    || !source.matches("[a-z][a-z0-9_-]{0,39}")
                    || repository == null
                    || !repository.matches("[a-zA-Z0-9_-]+/[a-zA-Z0-9_.-]+")
                    || repository.endsWith("/.")
                    || repository.endsWith("/..")
                    || secret == null
                    || secret.isBlank()
                    || secret.length() < 32
                    || uri.getHost() == null
                    || uri.getUserInfo() != null
                    || uri.getQuery() != null
                    || uri.getFragment() != null
                    || endpoint().endsWith("/")
                    || !("https".equals(uri.getScheme())
                            || ("http".equals(uri.getScheme())
                                    && "127.0.0.1".equals(uri.getHost()))))
                throw new IllegalArgumentException("Invalid GitHub configuration");
            for (var list : Arrays.asList(push, pullRequestBases, trustedHeads)) {
                if (list != null)
                    for (String pattern : list) {
                        if (!GitSources.validPath(
                                pattern.endsWith("/*")
                                        ? pattern.substring(0, pattern.length() - 2)
                                        : pattern))
                            throw new IllegalArgumentException("Invalid GitHub branch rule");
                    }
            }
        }

        boolean authentic(byte[] body, String signature) throws GeneralSecurityException {
            var mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            String expected = "sha256=" + HexFormat.of().formatHex(mac.doFinal(body));
            return MessageDigest.isEqual(
                    expected.getBytes(StandardCharsets.UTF_8),
                    signature.getBytes(StandardCharsets.UTF_8));
        }
    }

    private final Map<String, Hook> hooks = new HashMap<>();
    private final Map<String, RemoteWorkers.Target> targets = new HashMap<>();
    private final JdbcTemplate db;
    private final Builds builds;
    private final ProjectAccess access;

    GitHubHooks(
            JdbcTemplate db,
            Builds builds,
            ProjectAccess access,
            RemoteWorkers workers,
            @Value("${FLOWKERNEL_GITHUB_HOOKS:}") String file) {
        this.db = db;
        this.builds = builds;
        this.access = access;
        if (file.isBlank()) return;
        try {
            var secrets = new HashSet<String>();
            for (var hook :
                    JsonMapper.shared()
                            .readValue(Files.readAllBytes(Path.of(file)), Hook[].class)) {
                hook.validate();
                if (hook.platform() != null) {
                    targets.put(
                            hook.source(),
                            workers.select(
                                    hook.source(),
                                    Map.of(
                                            "platform",
                                            hook.platform(),
                                            "retryOnDisconnect",
                                            hook.retryLostLease().toString())));
                } else if (hook.retryLostLease()) throw new IllegalArgumentException();
                if (hooks.putIfAbsent(hook.source, hook) != null || !secrets.add(hook.secret))
                    throw new IllegalArgumentException();
            }
        } catch (IOException | RuntimeException e) {
            throw new IllegalArgumentException(
                    "Check FLOWKERNEL_GITHUB_HOOKS for unique sources, secrets and authorized"
                            + " platform pools");
        }
    }

    RemoteWorkers.Target target(String source) {
        return targets.get(source);
    }

    Hook get(String source) {
        return hooks.get(source);
    }

    boolean enabled() {
        return !hooks.isEmpty();
    }

    @GetMapping("/api/builds/github/events")
    List<Map<String, Object>> events(Authentication auth, @RequestParam String source) {
        access.scope(auth).require(source, false);
        return db.queryForList(
                """
                SELECT d.id,received_at,event,branch,revision,pr_number,state,
                       COALESCE(n.id,d.run_id) AS run_id,reported,report_attempts
                FROM github_delivery d LEFT JOIN job_run n ON n.retry_of=d.run_id
                WHERE source_id=? ORDER BY d.id DESC LIMIT 30
                """,
                source);
    }

    @PostMapping(value = "/api/github/{source}", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<?> accept(
            @PathVariable String source,
            @RequestHeader("X-GitHub-Event") String event,
            @RequestHeader("X-GitHub-Delivery") UUID delivery,
            @RequestHeader("X-Hub-Signature-256") String signature,
            HttpServletRequest request)
            throws IOException, GeneralSecurityException {
        var hook = hooks.get(source);
        if (hook == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        int limit = 2 * 1024 * 1024;
        byte[] payload = request.getInputStream().readNBytes(limit + 1);
        if (payload.length > limit) return ResponseEntity.status(413).build();
        if (!hook.authentic(payload, signature)) return ResponseEntity.status(401).build();
        request.setAttribute("audit.target", source);
        JsonNode root;
        try {
            root = JsonMapper.shared().readTree(payload);
        } catch (RuntimeException e) {
            return ResponseEntity.badRequest().build();
        }
        if (root == null || !root.isObject()) return ResponseEntity.badRequest().build();
        if (event.equals("ping")) return ResponseEntity.noContent().build();
        if (!hook.repository.equalsIgnoreCase(
                root.path("repository").path("full_name").asString("")))
            return ResponseEntity.status(403).build();
        var project = builds.sources().source(source);
        String branch, revision, base = null;
        Integer number = null;
        if (event.equals("push")) {
            String ref = root.path("ref").asString("");
            if (!ref.startsWith("refs/heads/") || root.path("deleted").asBoolean(false))
                return ResponseEntity.noContent().build();
            branch = ref.substring(11);
            revision = root.path("after").asString("");
        } else if (event.equals("pull_request")) {
            var pr = root.path("pull_request");
            var head = pr.path("head");
            if (project.image().isEmpty()
                    || !Set.of("opened", "reopened", "synchronize", "ready_for_review")
                            .contains(root.path("action").asString(""))
                    || pr.path("draft").asBoolean(false)
                    || !hook.repository.equalsIgnoreCase(
                            head.path("repo").path("full_name").asString("")))
                return ResponseEntity.noContent().build();
            branch = head.path("ref").asString("");
            revision = head.path("sha").asString("");
            base = pr.path("base").path("ref").asString("");
            number = root.path("number").asInt(0);
            if (number < 1 || !GitSources.validPath(base))
                return ResponseEntity.badRequest().build();
        } else return ResponseEntity.noContent().build();
        if (!GitSources.validPath(branch) || !revision.matches("[0-9a-f]{40}"))
            return ResponseEntity.badRequest().build();
        if (!hook.allows(branch, base)) return ResponseEntity.noContent().build();

        var fingerprint =
                HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(payload));
        var inserted =
                db.queryForList(
                        """
                        INSERT INTO github_delivery(source_id,delivery,payload_hash,repository,event,branch,revision,pr_number,base_branch)
                        VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id
                        """,
                        Long.class,
                        source,
                        delivery,
                        fingerprint,
                        hook.repository,
                        event,
                        branch,
                        revision,
                        number,
                        base);
        if (!inserted.isEmpty())
            return ResponseEntity.accepted().body(Map.of("id", inserted.getFirst()));
        var prior =
                db.queryForList(
                        """
                        SELECT id,payload_hash FROM github_delivery WHERE source_id=? AND (delivery=? OR payload_hash=?)
                        """,
                        source,
                        delivery,
                        fingerprint);
        if (prior.size() != 1 || !fingerprint.equals(prior.getFirst().get("payload_hash")))
            return ResponseEntity.status(409).build();
        return ResponseEntity.accepted().body(Map.of("id", prior.getFirst().get("id")));
    }
}
