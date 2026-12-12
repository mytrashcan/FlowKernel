package dev.flowkernel;

import java.io.IOException;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import java.util.concurrent.TimeUnit;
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
    private final Path repository;
    private final Path storage;

    Builds(JdbcTemplate db,@Value("${FLOWKERNEL_REPO}") String repo,
           @Value("${FLOWKERNEL_BUILDS}") String builds) {
        this.db=db;
        repository=Path.of(repo).toAbsolutePath();
        storage=Path.of(builds).toAbsolutePath();
    }

    String head() {
        try {
            var git=new ProcessBuilder("git","-C",repository.toString(),"rev-parse","--verify","refs/heads/main^{commit}").start();
            if (!git.waitFor(4,TimeUnit.SECONDS)) git.destroyForcibly();
            else if (git.exitValue()==0) {
                String revision=git.inputReader().readLine();
                if (revision!=null && revision.matches("[0-9a-f]{40}")) return revision;
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (IOException ignored) {}
        throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,"Git main unavailable");
    }

    @Transactional
    public long submit(String revision,UUID delivery) {
        if (delivery!=null) {
            db.query("SELECT pg_advisory_xact_lock(?)",rs->{},delivery.getLeastSignificantBits());
            var existing=db.queryForList("SELECT run_id FROM ci_build WHERE delivery=?",Long.class,delivery);
            if (!existing.isEmpty()) return existing.getFirst();
        }
        if (!head().equals(revision)) throw new ResponseStatusException(HttpStatus.CONFLICT,"main changed");
        long id=db.queryForObject("INSERT INTO job_run(job) VALUES ('worker-ci') RETURNING id",Long.class);
        db.update("INSERT INTO ci_build(run_id,revision,delivery) VALUES (?,?,?)",id,revision,delivery);
        return id;
    }

    List<Map<String,Object>> recent() {
        return db.queryForList("""
            SELECT b.run_id,b.revision,b.sha256,b.artifact_size,r.status,r.created_at,
                   r.worker_name,r.elapsed_ms,r.output,b.delivery IS NOT NULL AS webhook
            FROM ci_build b JOIN job_run r ON b.run_id=r.id ORDER BY r.id DESC LIMIT 50
            """);
    }

    String status(long id) {
        return db.queryForList("SELECT status FROM job_run JOIN ci_build ON run_id=id WHERE id=?",String.class,id)
            .stream().findFirst().orElseThrow(()->new ResponseStatusException(HttpStatus.NOT_FOUND));
    }

    Path logs(long id) { return storage.resolve(Long.toString(id)).resolve("build.log"); }

    byte[] artifact(long id) throws IOException,NoSuchAlgorithmException {
        String expected=db.queryForList("""
            SELECT sha256 FROM ci_build JOIN job_run ON id=run_id
            WHERE run_id=? AND status='SUCCEEDED' AND sha256 IS NOT NULL
            """,String.class,id).stream().findFirst().orElseThrow(()->new ResponseStatusException(HttpStatus.NOT_FOUND));
        Path file=storage.resolve(Long.toString(id)).resolve(FILE);
        if (!Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS))
            throw new ResponseStatusException(HttpStatus.GONE);
        if (Files.size(file)>64L*1024*1024) throw new ResponseStatusException(HttpStatus.CONFLICT);
        byte[] bytes=Files.readAllBytes(file);
        if (!MessageDigest.isEqual(MessageDigest.getInstance("SHA-256").digest(bytes),HexFormat.of().parseHex(expected)))
            throw new ResponseStatusException(HttpStatus.CONFLICT,"Artifact digest mismatch");
        return bytes;
    }
}
