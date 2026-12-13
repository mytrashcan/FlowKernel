package dev.flowkernel;

import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.nio.file.attribute.BasicFileAttributes;
import java.security.*;
import java.util.*;

@Service
class BuildRetention {
    record Policy(int logDays, int artifactDays, int keepLast, boolean enabled, long generation) {
        void validate() {
            if (logDays < 0
                    || logDays > 3650
                    || artifactDays < 0
                    || artifactDays > 3650
                    || keepLast < 1
                    || keepLast > 1000
                    || (enabled && logDays + artifactDays == 0))
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        }
    }

    record Item(
            long id, boolean log, boolean artifact, boolean docker, long bytes, boolean blocked) {}

    record Plan(Policy policy, List<Item> items, long bytes, boolean more, String token) {}

    record Result(int runs, int pending, long deletedBytes) {}

    private final JdbcTemplate db;
    private final Builds builds;
    private final TransactionTemplate tx;

    BuildRetention(JdbcTemplate db, Builds builds, TransactionTemplate tx) {
        this.db = db;
        this.builds = builds;
        this.tx = tx;
    }

    Policy policy(String source) {
        builds.sources().source(source);
        return db
                .query(
                        """
                        SELECT log_days,artifact_days,keep_last,enabled,generation FROM build_retention WHERE source_id=?
                        """,
                        (rs, n) ->
                                new Policy(
                                        rs.getInt(1),
                                        rs.getInt(2),
                                        rs.getInt(3),
                                        rs.getBoolean(4),
                                        rs.getLong(5)),
                        source)
                .stream()
                .findFirst()
                .orElse(new Policy(30, 14, 5, false, 0));
    }

    private Path path(long id, boolean artifact, boolean docker) {
        Path log = builds.logs(id);
        return artifact ? log.resolveSibling(docker ? "artifact.bin" : Builds.FILE) : log;
    }

    // Only fixed filenames under a numeric run directory are eligible. Never walk a tree.
    private long inspect(Path file, boolean delete) throws IOException {
        try {
            for (Path dir : List.of(file.getParent().getParent(), file.getParent())) {
                var attrs =
                        Files.readAttributes(
                                dir, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
                if (!attrs.isDirectory() || attrs.isOther() || attrs.isSymbolicLink())
                    throw new IOException("Unsafe build directory");
            }
            var attrs =
                    Files.readAttributes(
                            file, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
            if (!attrs.isRegularFile() || attrs.isOther())
                throw new IOException("Unsafe build file");
            if (delete) Files.delete(file);
            return attrs.size();
        } catch (NoSuchFileException missing) {
            return 0;
        }
    }

    private Item item(long id, boolean log, boolean artifact, boolean docker) {
        try {
            long bytes = log ? inspect(path(id, false, docker), false) : 0;
            if (artifact) bytes += inspect(path(id, true, docker), false);
            return new Item(id, log, artifact, docker, bytes, false);
        } catch (IOException e) {
            return new Item(id, log, artifact, docker, 0, true);
        }
    }

    synchronized Plan preview(String source, Policy proposed) {
        proposed.validate();
        if (policy(source).generation() != proposed.generation()) throw stale();
        var rows =
                db.query(
                        """
                        WITH ranked AS (
                            SELECT b.run_id,b.log_pending,b.artifact_pending,b.log_expired_at,b.artifact_expired_at,
                                b.sha256,b.artifact_name,b.cleanup_attempted_at,r.finished_at,
                                count(*) FILTER (WHERE r.status<>'CANCELLED') OVER w AS log_rank,count(b.sha256) OVER w AS artifact_rank
                            FROM ci_build b JOIN job_run r ON r.id=b.run_id
                            WHERE b.source_id=? AND r.finished_at IS NOT NULL
                              AND r.status IN ('SUCCEEDED','FAILED','TIMED_OUT','INTERRUPTED','CANCELLED')
                            WINDOW w AS (ORDER BY r.finished_at DESC,b.run_id DESC)
                        ), due AS (
                            SELECT *,log_pending OR (log_expired_at IS NULL AND ?>0 AND log_rank>?
                                AND finished_at<=now()-?*interval '24 hours') AS logs,
                                artifact_pending OR (sha256 IS NOT NULL AND artifact_expired_at IS NULL AND ?>0 AND artifact_rank>?
                                AND finished_at<=now()-?*interval '24 hours') AS expire_artifact
                            FROM ranked
                        )
                        SELECT run_id,logs,expire_artifact,artifact_name IS NOT NULL FROM due WHERE logs OR expire_artifact
                        ORDER BY cleanup_attempted_at NULLS FIRST,finished_at,run_id LIMIT 101
                        """,
                        (rs, n) ->
                                item(
                                        rs.getLong(1),
                                        rs.getBoolean(2),
                                        rs.getBoolean(3),
                                        rs.getBoolean(4)),
                        source,
                        proposed.logDays(),
                        proposed.keepLast(),
                        proposed.logDays(),
                        proposed.artifactDays(),
                        proposed.keepLast(),
                        proposed.artifactDays());
        var items = rows.stream().limit(100).toList();
        try {
            var digest = MessageDigest.getInstance("SHA-256");
            String token =
                    HexFormat.of()
                            .formatHex(
                                    digest.digest(
                                            (source + proposed + items)
                                                    .getBytes(StandardCharsets.UTF_8)));
            return new Plan(
                    proposed,
                    items,
                    items.stream().mapToLong(Item::bytes).sum(),
                    rows.size() > 100,
                    token);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private ResponseStatusException stale() {
        return new ResponseStatusException(HttpStatus.CONFLICT, "Review a fresh preview");
    }

    synchronized Policy save(String source, Policy proposed, String token) {
        if (!preview(source, proposed).token().equals(token)) throw stale();
        int count =
                db.update(
                        """
                        INSERT INTO build_retention(source_id,log_days,artifact_days,keep_last,enabled)
                        VALUES (?,?,?,?,?)
                        ON CONFLICT(source_id) DO UPDATE SET log_days=excluded.log_days,artifact_days=excluded.artifact_days,
                            keep_last=excluded.keep_last,enabled=excluded.enabled,generation=build_retention.generation+1
                        WHERE build_retention.generation=?
                        """,
                        source,
                        proposed.logDays(),
                        proposed.artifactDays(),
                        proposed.keepLast(),
                        proposed.enabled(),
                        proposed.generation());
        if (count != 1) throw stale();
        return policy(source);
    }

    synchronized Result run(String source, String token, String actor) {
        var plan = preview(source, policy(source));
        if (!plan.token().equals(token)) throw stale();
        return apply(source, plan, actor);
    }

    synchronized void automatic(String source) {
        var saved = policy(source);
        if (saved.enabled()) apply(source, preview(source, saved), "system:retention");
    }

    private Result apply(String source, Plan plan, String actor) {
        if (plan.items().isEmpty()) return new Result(0, 0, 0);
        // Commit the expiry decision before touching disk. A crash leaves a retryable marker.
        tx.executeWithoutResult(
                status -> {
                    for (Item item : plan.items()) {
                        int count =
                                db.update(
                                        """
                                        UPDATE ci_build b SET
                                            log_expired_at=CASE WHEN ? THEN coalesce(log_expired_at,now()) ELSE log_expired_at END,
                                            artifact_expired_at=CASE WHEN ? THEN coalesce(artifact_expired_at,now())
                                                ELSE artifact_expired_at END,
                                            log_pending=?,artifact_pending=?,cleanup_attempted_at=now()
                                        FROM job_run r WHERE b.run_id=? AND b.source_id=? AND r.id=b.run_id
                                            AND r.finished_at IS NOT NULL
                                                AND r.status IN ('SUCCEEDED','FAILED','TIMED_OUT','INTERRUPTED','CANCELLED')
                                        """,
                                        item.log(),
                                        item.artifact(),
                                        item.log(),
                                        item.artifact(),
                                        item.id(),
                                        source);
                        if (count != 1) throw stale();
                    }
                    db.update(
                            """
                            INSERT INTO audit_event(actor,action,target,response_code) VALUES (?,'RETENTION EXPIRE',?,202)
                            """,
                            actor,
                            source
                                    + " "
                                    + plan.items().stream()
                                            .map(
                                                    i ->
                                                            i.id()
                                                                    + (i.log() ? "L" : "")
                                                                    + (i.artifact() ? "A" : ""))
                                            .toList());
                });
        long bytes = 0;
        int pending = 0;
        for (var i : plan.items()) {
            boolean log = i.log(), artifact = i.artifact();
            try {
                if (log) bytes += inspect(path(i.id(), false, i.docker()), true);
                log = false;
            } catch (IOException ignored) {
                /* Retry on a later pass. */
            }
            try {
                if (artifact) bytes += inspect(path(i.id(), true, i.docker()), true);
                artifact = false;
            } catch (IOException ignored) {
                /* Retry on a later pass. */
            }
            if (log || artifact) pending++;
            db.update(
                    "UPDATE ci_build SET log_pending=?,artifact_pending=? WHERE run_id=?",
                    log,
                    artifact,
                    i.id());
        }
        Result result = new Result(plan.items().size(), pending, bytes);
        db.update(
                "INSERT INTO audit_event(actor,action,target,response_code) VALUES (?,'RETENTION"
                        + " FINISH',?,?)",
                actor,
                source + " " + result,
                pending == 0 ? 200 : 207);
        return result;
    }
}
