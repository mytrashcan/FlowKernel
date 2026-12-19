package dev.flowkernel;

import static java.nio.file.StandardOpenOption.*;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.io.*;
import java.nio.channels.Channels;
import java.nio.file.*;
import java.security.*;
import java.util.*;

@Service
class Builds {
    static final String FILE = "flowkernel-worker-linux-arm64";
    private final JdbcTemplate db;
    private final GitSources sources;
    private final Path storage;

    GitSources sources() {
        return sources;
    }

    Builds(
            JdbcTemplate db,
            @Value("${FLOWKERNEL_REPO}") String repo,
            @Value("${FLOWKERNEL_BUILDS}") String builds,
            @Value("${FLOWKERNEL_SOURCES:}") String config) {
        this.db = db;
        storage = Path.of(builds).toAbsolutePath();
        sources = new GitSources(Path.of(repo).toAbsolutePath(), storage, config);
    }

    String head() {
        return sources.head(GitSources.LOCAL);
    }

    @Transactional
    public long submit(String revision, UUID delivery) {
        if (delivery != null) {
            db.query(
                    "SELECT pg_advisory_xact_lock(?)",
                    rs -> {},
                    delivery.getLeastSignificantBits());
            var existing =
                    db.queryForList(
                            "SELECT run_id FROM ci_build WHERE delivery=?", Long.class, delivery);
            if (!existing.isEmpty()) return existing.getFirst();
        }
        return submitSource(GitSources.LOCAL, revision, delivery);
    }

    long submitSource(String id, String revision, UUID delivery) {
        return sources.pin(id, revision, source -> enqueue(source, revision, delivery));
    }

    long submitManual(String id, String revision, RemoteWorkers.Target target) {
        return sources.pin(id, revision, source -> enqueue(source, revision, null, target));
    }

    long enqueue(GitSources.Source source, String revision, UUID delivery) {
        return enqueue(source, revision, delivery, null);
    }

    long enqueue(
            GitSources.Source source, String revision, UUID delivery, RemoteWorkers.Target target) {
        // One SQL statement keeps the run and its immutable checkout metadata atomic.
        return db.queryForObject(
                """
                WITH queued AS (INSERT INTO job_run(job,retries) VALUES ('worker-ci',?) RETURNING id)
                INSERT INTO ci_build(run_id, revision, delivery, source_id, branch, module_dir, image, target_worker, target_platform)
                SELECT id, ?, ?, ?, ?, ?, ?, ?, ? FROM queued RETURNING run_id
                """,
                Long.class,
                target != null && target.retry() ? 1 : 0,
                revision,
                delivery,
                source.id(),
                source.branch(),
                source.module(),
                source.image(),
                target == null ? null : target.name(),
                target == null ? null : target.platform());
    }

    List<Map<String, Object>> recent() {
        return recent(null);
    }

    List<Map<String, Object>> recent(String source) {
        return recent(source, new ProjectAccess.Scope(true, Set.of(), Set.of()));
    }

    List<Map<String, Object>> recent(String source, ProjectAccess.Scope scope) {
        if (source != null) sources.source(source);
        return db.queryForList(
                """
                SELECT b.run_id, r.attempt, r.retry_of, (r.attempt<=r.retries) AS retry_on_disconnect,
                       b.target_worker, b.target_platform, b.revision, b.sha256, b.artifact_size,
                       b.log_expired_at, b.artifact_expired_at, r.status, r.created_at,
                       b.source_id, b.branch, b.module_dir, b.image, b.artifact_name,
                       r.worker_name, r.elapsed_ms, r.output,
                       (b.delivery IS NOT NULL OR g.id IS NOT NULL) AS webhook,
                       g.event AS github_event, g.pr_number, g.reported AS github_status
                FROM ci_build b JOIN job_run r ON b.run_id=r.id LEFT JOIN github_delivery g ON g.run_id=COALESCE(r.retry_of,b.run_id)
                WHERE (?::text IS NULL OR b.source_id=?) AND (? OR b.source_id=ANY(?::text[])) ORDER BY r.id DESC LIMIT 50
                """,
                source,
                source,
                scope.admin(),
                scope.sources());
    }

    String filename(long id) {
        return db.queryForObject(
                "SELECT source_id,artifact_name FROM ci_build WHERE run_id=?",
                (rs, i) -> {
                    String source = rs.getString(1), name = rs.getString(2);
                    if (name != null) return source + "-" + id + "-" + name;
                    return (GitSources.LOCAL.equals(source) ? FILE : source + "-linux-arm64")
                            + "-"
                            + id;
                },
                id);
    }

    String status(long id) {
        return db
                .queryForList(
                        "SELECT status FROM job_run JOIN ci_build ON run_id=id WHERE id=?",
                        String.class,
                        id)
                .stream()
                .findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
    }

    Path logs(long id) {
        return storage.resolve(Long.toString(id)).resolve("build.log");
    }

    void requireLog(long id) {
        if (Boolean.TRUE.equals(
                db.queryForObject(
                        "SELECT EXISTS(SELECT 1 FROM ci_build WHERE run_id=? AND log_expired_at IS"
                                + " NOT NULL)",
                        Boolean.class,
                        id))) throw new ResponseStatusException(HttpStatus.GONE);
    }

    @FunctionalInterface
    interface Download {
        void send(InputStream verified, long size) throws IOException;
    }

    void artifact(long id, Download download) throws IOException, NoSuchAlgorithmException {
        var row =
                db
                        .queryForList(
                                """
                                SELECT sha256,artifact_name,artifact_size,artifact_expired_at FROM ci_build JOIN job_run ON id=run_id
                                WHERE run_id=? AND status='SUCCEEDED' AND sha256 IS NOT NULL
                                """,
                                id)
                        .stream()
                        .findFirst()
                        .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        if (row.get("artifact_expired_at") != null)
            throw new ResponseStatusException(HttpStatus.GONE);
        String expected = (String) row.get("sha256");
        Path file =
                storage.resolve(Long.toString(id))
                        .resolve(row.get("artifact_name") == null ? FILE : "artifact.bin");
        if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS))
            throw new ResponseStatusException(HttpStatus.GONE);
        long size = row.get("artifact_size") instanceof Number n ? n.longValue() : -1;
        if (size <= 0 || size > 64L * 1024 * 1024 || Files.size(file) != size)
            throw new ResponseStatusException(HttpStatus.CONFLICT);

        // Send the exact bytes we verified, even if the original changes during download.
        var digest = MessageDigest.getInstance("SHA-256");
        Path snapshot = Files.createTempFile("flowkernel-", ".download");
        try (var channel =
                Files.newByteChannel(
                        snapshot, READ, WRITE, DELETE_ON_CLOSE, LinkOption.NOFOLLOW_LINKS)) {
            try (var input = Files.newInputStream(file, LinkOption.NOFOLLOW_LINKS)) {
                var out = Channels.newOutputStream(channel);
                byte[] buffer = new byte[65536];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    if (channel.position() + count > size)
                        throw new ResponseStatusException(HttpStatus.CONFLICT);
                    digest.update(buffer, 0, count);
                    out.write(buffer, 0, count);
                }
            }
            if (channel.position() != size
                    || !MessageDigest.isEqual(digest.digest(), HexFormat.of().parseHex(expected)))
                throw new ResponseStatusException(HttpStatus.CONFLICT, "Artifact digest mismatch");
            download.send(Channels.newInputStream(channel.position(0)), size);
        } finally {
            Files.deleteIfExists(snapshot);
        }
    }
}
