package dev.flowkernel;

import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.Authentication;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.util.*;

@Service
class ProjectAccess {
    private final JdbcTemplate db;
    private final Builds builds;
    private final Accounts accounts;

    ProjectAccess(JdbcTemplate db, Builds builds, Accounts accounts) {
        this.db = db;
        this.builds = builds;
        this.accounts = accounts;
    }

    record Grant(String username, String source, String role) {}

    record Scope(boolean admin, Set<String> readable, Set<String> writable) {
        boolean reads(String source) {
            return admin || readable.contains(source);
        }

        boolean writes(String source) {
            return admin || writable.contains(source);
        }

        void require(String source, boolean write) {
            if (source == null || !reads(source))
                throw new ResponseStatusException(HttpStatus.NOT_FOUND);
            if (write && !writes(source)) throw new ResponseStatusException(HttpStatus.FORBIDDEN);
        }

        String[] sources() {
            return readable.toArray(String[]::new);
        }

        String[] operators() {
            return writable.toArray(String[]::new);
        }
    }

    Scope scope(Authentication auth) {
        var roles =
                auth.getAuthorities().stream()
                        .map(a -> a.getAuthority())
                        .collect(java.util.stream.Collectors.toSet());
        if (roles.contains("ROLE_ADMIN")) return new Scope(true, Set.of(), Set.of());
        var read = new HashSet<String>();
        var write = new HashSet<String>();
        for (var source : builds.sources().list()) {
            String id = source.id();
            if (roles.contains("VIEWER:" + id) || roles.contains("OPERATOR:" + id)) read.add(id);
            if (roles.contains("ROLE_OPERATOR") && roles.contains("OPERATOR:" + id)) write.add(id);
        }
        return new Scope(false, read, write);
    }

    void requireRun(Authentication auth, long id, boolean write) {
        var scope = scope(auth);
        var row =
                db
                        .queryForList(
                                """
                                SELECT r.job,b.source_id FROM job_run r LEFT JOIN ci_build b ON b.run_id=r.id WHERE r.id=?
                                """,
                                id)
                        .stream()
                        .findFirst()
                        .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        if ("worker-ci".equals(row.get("job"))) scope.require((String) row.get("source_id"), write);
    }

    boolean valid(Authentication auth) {
        return accounts.valid(auth);
    }

    List<Grant> list() {
        return db.query(
                "SELECT username,source_id,role FROM project_grant ORDER BY source_id,username",
                (rs, i) -> new Grant(rs.getString(1), rs.getString(2), rs.getString(3)));
    }

    @Transactional
    public void change(Grant grant) {
        String role = grant.role();
        if (role == null || !Set.of("NONE", "VIEWER", "OPERATOR").contains(role))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        if (!role.equals("NONE")) builds.sources().source(grant.source());
        var account =
                db
                        .queryForList(
                                "SELECT role FROM operator_account WHERE username=? FOR UPDATE",
                                String.class,
                                grant.username())
                        .stream()
                        .findFirst()
                        .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        if (account.equals("ADMIN") || (role.equals("OPERATOR") && !account.equals("OPERATOR")))
            throw new ResponseStatusException(HttpStatus.CONFLICT);
        int changed =
                role.equals("NONE")
                        ? db.update(
                                "DELETE FROM project_grant WHERE username=? AND source_id=?",
                                grant.username(),
                                grant.source())
                        : db.update(
                                """
                                INSERT INTO project_grant(username,source_id,role) VALUES (?,?,?)
                                ON CONFLICT(username,source_id) DO UPDATE SET role=excluded.role
                                WHERE project_grant.role<>excluded.role
                                """,
                                grant.username(),
                                grant.source(),
                                role);
        if (changed > 0)
            db.update(
                    "UPDATE operator_account SET generation=generation+1 WHERE username=?",
                    grant.username());
    }
}
