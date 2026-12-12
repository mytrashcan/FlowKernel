package dev.flowkernel;

import java.io.IOException;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
class Builds {
    static final String FILE="flowkernel-worker-linux-arm64";
    private final JdbcTemplate db;
    private final GitSources sources;
    private final Path storage;

    GitSources sources() { return sources; }

    Builds(JdbcTemplate db,@Value("${FLOWKERNEL_REPO}") String repo,
           @Value("${FLOWKERNEL_BUILDS}") String builds,
           @Value("${FLOWKERNEL_SOURCES:}") String config) {
        this.db=db;
        storage=Path.of(builds).toAbsolutePath();
        sources=new GitSources(Path.of(repo).toAbsolutePath(),storage,config);
    }

    String head() { return sources.head(GitSources.LOCAL); }

    @Transactional
    public long submit(String revision,UUID delivery) {
        if (delivery!=null) {
            db.query("SELECT pg_advisory_xact_lock(?)",rs->{},delivery.getLeastSignificantBits());
            var existing=db.queryForList("SELECT run_id FROM ci_build WHERE delivery=?",Long.class,delivery);
            if (!existing.isEmpty()) return existing.getFirst();
        }
        return submitSource(GitSources.LOCAL,revision,delivery);
    }

    long submitSource(String id, String revision, UUID delivery) {
        var source = sources.pin(id,revision);
        // One SQL statement keeps the run and its immutable checkout metadata atomic.
        return db.queryForObject("""
            WITH queued AS (INSERT INTO job_run(job) VALUES ('worker-ci') RETURNING id)
            INSERT INTO ci_build(run_id, revision, delivery, source_id, branch, module_dir, image)
            SELECT id, ?, ?, ?, ?, ?, ? FROM queued RETURNING run_id
            """,Long.class,revision,delivery,source.id(),source.branch(),source.module(),source.image());
    }

    List<Map<String,Object>> recent() { return recent(null); }

    List<Map<String,Object>> recent(String source) {
        if (source!=null) sources.source(source);
        return db.queryForList("""
            SELECT b.run_id,b.revision,b.sha256,b.artifact_size,r.status,r.created_at,
                   b.source_id,b.branch,b.module_dir,b.image,b.artifact_name,r.worker_name,r.elapsed_ms,r.output,b.delivery IS NOT NULL AS webhook
            FROM ci_build b JOIN job_run r ON b.run_id=r.id
            WHERE (?::text IS NULL OR b.source_id=?) ORDER BY r.id DESC LIMIT 50
            """,source,source);
    }

    String filename(long id) {
        return db.queryForObject("SELECT source_id,artifact_name FROM ci_build WHERE run_id=?", (rs,i) -> {
            String source = rs.getString(1), name = rs.getString(2);
            if (name != null) return source+"-"+id+"-"+name;
            return (GitSources.LOCAL.equals(source) ? FILE : source+"-linux-arm64")+"-"+id;
        },id);
    }

    String status(long id) {
        return db.queryForList("SELECT status FROM job_run JOIN ci_build ON run_id=id WHERE id=?",String.class,id)
            .stream().findFirst().orElseThrow(()->new ResponseStatusException(HttpStatus.NOT_FOUND));
    }

    Path logs(long id) { return storage.resolve(Long.toString(id)).resolve("build.log"); }

    byte[] artifact(long id) throws IOException,NoSuchAlgorithmException {
        var row=db.queryForList("""
            SELECT sha256,artifact_name FROM ci_build JOIN job_run ON id=run_id
            WHERE run_id=? AND status='SUCCEEDED' AND sha256 IS NOT NULL
            """,id).stream().findFirst().orElseThrow(()->new ResponseStatusException(HttpStatus.NOT_FOUND));
        String expected = (String)row.get("sha256");
        Path file=storage.resolve(Long.toString(id)).resolve(row.get("artifact_name")==null ? FILE : "artifact.bin");
        if (!Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS))
            throw new ResponseStatusException(HttpStatus.GONE);
        if (Files.size(file)>64L*1024*1024) throw new ResponseStatusException(HttpStatus.CONFLICT);
        byte[] bytes=Files.readAllBytes(file);
        if (!MessageDigest.isEqual(MessageDigest.getInstance("SHA-256").digest(bytes),HexFormat.of().parseHex(expected)))
            throw new ResponseStatusException(HttpStatus.CONFLICT,"Artifact digest mismatch");
        return bytes;
    }
}
