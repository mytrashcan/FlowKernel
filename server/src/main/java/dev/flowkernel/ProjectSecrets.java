package dev.flowkernel;

import dev.flowkernel.rpc.SecretRequest;
import dev.flowkernel.rpc.SecretValues;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

import java.nio.charset.StandardCharsets;
import java.util.*;

import javax.crypto.Cipher;

@Service
class ProjectSecrets {
    private final JdbcTemplate db;
    private final GitSources sources;
    private final SecretCipher cipher;

    ProjectSecrets(JdbcTemplate db, Builds builds, @Value("${FLOWKERNEL_MASTER_KEY:}") String hex) {
        this.db = db;
        this.sources = builds.sources();
        cipher = new SecretCipher(hex);
    }

    List<Map<String, Object>> list() {
        return db.queryForList(
                "SELECT source_id,name,updated_at FROM project_secret ORDER BY source_id,name");
    }

    void put(String source, String name, String value) {
        if (sources.source(source).image().isEmpty()
                || !name.matches("FK_[A-Z][A-Z0-9_]{0,47}")
                || value == null
                || !value.matches("[ -~]{8,4096}")
                || value.isBlank()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        if (!cipher.available()) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE);
        byte[] nonce = cipher.nonce();
        byte[] encrypted =
                cipher.crypt(
                        Cipher.ENCRYPT_MODE,
                        sources.binding(source) + "\0" + name,
                        nonce,
                        value.getBytes(StandardCharsets.US_ASCII));
        db.update(
                """
                INSERT INTO project_secret(source_id,name,nonce,ciphertext) VALUES (?,?,?,?)
                ON CONFLICT(source_id,name) DO UPDATE SET nonce=excluded.nonce,
                    ciphertext=excluded.ciphertext,updated_at=now()
                """,
                source,
                name,
                nonce,
                encrypted);
    }

    void remove(String source, String name) {
        if (db.update("DELETE FROM project_secret WHERE source_id=? AND name=?", source, name) == 0)
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
    }

    // The worker supplies only its lease and requested names. Resolve the project from the live
    // run.
    SecretValues resolve(SecretRequest request) {
        var lease = request.getLease();
        var names = request.getNamesList();
        if (!cipher.available()
                || names.isEmpty()
                || names.size() > 16
                || new HashSet<>(names).size() != names.size())
            throw new IllegalArgumentException();
        var values = SecretValues.newBuilder();
        db.query(
                """
                SELECT b.source_id,b.branch,b.module_dir,b.image,s.name,s.nonce,s.ciphertext
                FROM job_run r JOIN ci_build b ON b.run_id=r.id JOIN project_secret s ON s.source_id=b.source_id
                WHERE r.id=? AND r.worker_name=? AND r.lease_token=? AND r.lease_until>now()
                  AND NOT EXISTS (SELECT 1 FROM github_delivery g WHERE g.run_id=COALESCE(r.retry_of,b.run_id) AND g.event='pull_request')
                  AND r.status='RUNNING' AND b.image<>'' AND s.name=ANY(?::text[])
                """,
                rs -> {
                    String id = rs.getString(1), name = rs.getString(5);
                    if (!sources.list()
                            .contains(
                                    new GitSources.Source(
                                            id, rs.getString(2), rs.getString(3), rs.getString(4))))
                        throw new IllegalArgumentException();
                    byte[] value =
                            cipher.crypt(
                                    Cipher.DECRYPT_MODE,
                                    sources.binding(id) + "\0" + name,
                                    rs.getBytes(6),
                                    rs.getBytes(7));
                    values.putValues(name, new String(value, StandardCharsets.US_ASCII));
                },
                lease.getId(),
                lease.getWorker(),
                UUID.fromString(lease.getToken()),
                names.toArray(String[]::new));
        if (values.getValuesCount() != names.size()) throw new IllegalArgumentException();
        return values.build();
    }
}
