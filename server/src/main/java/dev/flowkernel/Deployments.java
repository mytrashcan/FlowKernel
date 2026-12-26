package dev.flowkernel;

import jakarta.annotation.PostConstruct;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.Authentication;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.util.*;

@RestController
class Deployments {
    record Request(long run, String environment, String sha256) {}

    record Decision(String action, String sha256) {}

    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final ProjectAccess access;
    private final Builds builds;
    private final DeploymentTargets targets;

    Deployments(
            JdbcTemplate db,
            TransactionTemplate tx,
            ProjectAccess access,
            Builds builds,
            @Value("${FLOWKERNEL_DEPLOY_TARGETS:}") String config)
            throws IOException {
        this.db = db;
        this.tx = tx;
        this.access = access;
        this.builds = builds;
        targets = new DeploymentTargets(config);
    }

    @GetMapping("/api/deployments")
    Map<String, Object> history(Authentication auth, @RequestParam String source) {
        var scope = access.scope(auth);
        scope.require(source, false);
        builds.sources().source(source);
        return Map.of(
                "environments",
                targets.environments(source),
                "admin",
                scope.admin(),
                "username",
                auth.getName(),
                "items",
                db.queryForList(
                        """
                        SELECT id,run_id,revision,sha256,environment,requested_by,requested_at,
                            decided_by,decided_at,finished_at,previous_id,status,detail
                        FROM deployment WHERE source_id=?
                        ORDER BY (status IN ('PENDING','DEPLOYING','ROLLBACK_FAILED')) DESC,id DESC LIMIT 50
                        """,
                        source));
    }

    @PostMapping("/api/deployments")
    @ResponseStatus(HttpStatus.CREATED)
    Map<String, Long> request(Authentication auth, @RequestBody Request request) {
        access.requireRun(auth, request.run, true);
        var source =
                db
                        .queryForList(
                                "SELECT source_id FROM ci_build WHERE run_id=?",
                                String.class,
                                request.run)
                        .stream()
                        .findFirst()
                        .orElseThrow(() -> error(HttpStatus.NOT_FOUND));
        builds.sources().source(source);
        var target =
                targets.find(source, request.environment)
                        .orElseThrow(() -> error(HttpStatus.NOT_FOUND));
        var ids =
                db.queryForList(
                        """
                        INSERT INTO deployment(run_id,source_id,revision,sha256,environment,target_hash,requested_by)
                        SELECT run_id,source_id,revision,sha256,?,?,? FROM ci_build JOIN job_run ON id=run_id
                        WHERE run_id=? AND NOT EXISTS (
                            SELECT 1 FROM github_delivery g
                            WHERE g.run_id=COALESCE(job_run.retry_of,ci_build.run_id) AND g.event='pull_request')
                          AND status='SUCCEEDED' AND sha256=? AND artifact_expired_at IS NULL
                        ON CONFLICT DO NOTHING RETURNING id
                        """,
                        Long.class,
                        request.environment,
                        target.hash(),
                        auth.getName(),
                        request.run,
                        request.sha256);
        if (ids.isEmpty()) throw error(HttpStatus.CONFLICT);
        return Map.of("id", ids.getFirst());
    }

    private record Release(
            long id,
            long run,
            String source,
            String environment,
            String binding,
            String requester,
            String sha,
            String status) {}

    private List<Release> releases(String where, Object... params) {
        return db.query(
                "SELECT * FROM deployment WHERE " + where,
                (rs, i) ->
                        new Release(
                                rs.getLong("id"),
                                rs.getLong("run_id"),
                                rs.getString("source_id"),
                                rs.getString("environment"),
                                rs.getString("target_hash"),
                                rs.getString("requested_by"),
                                rs.getString("sha256"),
                                rs.getString("status")),
                params);
    }

    @PostMapping("/api/admin/deployments/{id}")
    synchronized Map<String, Object> decide(
            Authentication auth, @PathVariable long id, @RequestBody Decision decision) {
        if (!access.scope(auth).admin()) throw error(HttpStatus.FORBIDDEN);
        var release =
                releases("id=?", id).stream()
                        .findFirst()
                        .orElseThrow(() -> error(HttpStatus.NOT_FOUND));
        String actor = auth.getName();
        if (!release.sha.equals(decision.sha256)) throw error(HttpStatus.CONFLICT);
        if ("retry".equals(decision.action) && release.status.equals("ROLLBACK_FAILED"))
            return rollback(release, target(release), actor);
        if (!release.status.equals("PENDING")) throw error(HttpStatus.CONFLICT);
        if ("reject".equals(decision.action)) {
            db.update(
                    """
                    UPDATE deployment SET status='REJECTED',decided_by=?,decided_at=now(),finished_at=now()
                    WHERE id=? AND status='PENDING'
                    """,
                    actor,
                    id);
            return Map.of("id", id, "status", "REJECTED");
        }
        if (!"approve".equals(decision.action)) throw error(HttpStatus.BAD_REQUEST);
        if (release.environment.equals("production") && actor.equals(release.requester))
            throw error(HttpStatus.FORBIDDEN);
        var destination = target(release);
        builds.sources().source(release.source);
        var previous =
                releases(
                                "target_hash=? AND status='SUCCEEDED' ORDER BY id DESC LIMIT 1",
                                release.binding)
                        .stream()
                        .findFirst()
                        .orElse(null);
        try {
            builds.artifact(
                    release.run,
                    (stream, size) ->
                            destination.stage(
                                    id,
                                    stream,
                                    release.sha,
                                    previous == null ? null : previous.sha));
        } catch (Exception e) {
            db.update("UPDATE deployment SET decided_by=?,decided_at=now() WHERE id=?", actor, id);
            destination.clean(id);
            return finish(id, actor, "FAILED", "PRECHECK_FAILED");
        }
        // Commit the recovery intent before the atomic file replacement.
        if (db.update(
                        """
                        UPDATE deployment SET status='DEPLOYING',decided_by=?,decided_at=now(),previous_id=?
                        WHERE id=? AND status='PENDING'
                        """,
                        actor,
                        previous == null ? null : previous.id,
                        id)
                != 1) throw error(HttpStatus.CONFLICT);
        try {
            destination.publish(id, release.sha, previous == null ? null : previous.sha);
            destination.check(release.sha);
        } catch (IOException | RuntimeException e) {
            return rollback(release, destination, actor);
        }
        var result = finish(id, actor, "SUCCEEDED", "HEALTHY");
        destination.clean(id);
        return result;
    }

    private DeploymentTargets.Target target(Release release) {
        return targets.find(release.source, release.environment)
                .filter(t -> t.hash().equals(release.binding))
                .orElseThrow(() -> error(HttpStatus.CONFLICT));
    }

    private Map<String, Object> rollback(
            Release release, DeploymentTargets.Target target, String actor) {
        var prior =
                db.queryForList(
                        """
                        SELECT p.sha256 FROM deployment d JOIN deployment p ON d.previous_id=p.id WHERE d.id=?
                        """,
                        String.class,
                        release.id);
        try {
            target.restore(release.id, release.sha, prior.isEmpty() ? null : prior.getFirst());
        } catch (IOException | RuntimeException e) {
            return finish(release.id, actor, "ROLLBACK_FAILED", "RECOVERY_REQUIRED");
        }
        target.clean(release.id);
        return finish(
                release.id,
                actor,
                prior.isEmpty() ? "FAILED" : "ROLLED_BACK",
                prior.isEmpty() ? "FIRST_RELEASE_REMOVED" : "PREVIOUS_HEALTHY");
    }

    @PostConstruct
    void recover() {
        for (var release : releases("status='DEPLOYING'")) {
            targets.find(release.source, release.environment)
                    .filter(t -> t.hash().equals(release.binding))
                    .ifPresent(t -> rollback(release, t, "system:deploy"));
        }
    }

    private Map<String, Object> finish(long id, String actor, String status, String detail) {
        tx.executeWithoutResult(
                ignored -> {
                    db.update(
                            "UPDATE deployment SET status=?,detail=?,finished_at=now() WHERE id=?",
                            status,
                            detail,
                            id);
                    db.update(
                            "INSERT INTO audit_event(actor,action,target,response_code) VALUES"
                                    + " (?,?,?,?)",
                            actor,
                            "DEPLOY " + status,
                            Long.toString(id),
                            status.equals("SUCCEEDED") ? 200 : 500);
                });
        return Map.of("id", id, "status", status, "detail", detail);
    }

    private static ResponseStatusException error(HttpStatus status) {
        return new ResponseStatusException(status);
    }
}
