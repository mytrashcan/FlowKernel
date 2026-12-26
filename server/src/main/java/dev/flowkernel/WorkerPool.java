package dev.flowkernel;

import dev.flowkernel.rpc.*;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.*;

@Service
class WorkerPool {
    private final JdbcTemplate db;
    private final RunQueue queue;
    private final long timeout;
    private final BuildTimeouts buildTimeouts;
    private final RemoteWorkers remotes;
    private final WorkerFiles files;

    RemoteWorkers remotes() {
        return remotes;
    }

    WorkerFiles files() {
        return files;
    }

    WorkerPool(
            JdbcTemplate db,
            RunQueue queue,
            @Value("${flowkernel.timeout-ms}") long timeout,
            RemoteWorkers remotes,
            WorkerFiles files,
            BuildTimeouts buildTimeouts) {
        this.buildTimeouts = buildTimeouts;
        this.remotes = remotes;
        this.files = files;
        this.db = db;
        this.queue = queue;
        this.timeout = timeout;
    }

    List<Map<String, Object>> nodes() {
        return nodes(new ProjectAccess.Scope(true, Set.of(), Set.of()));
    }

    List<Map<String, Object>> nodes(ProjectAccess.Scope scope) {
        return db.queryForList(
                """
                SELECT w.name,w.platform,w.last_seen,w.draining,
                       CASE WHEN ? THEN w.go_max_procs END AS go_max_procs,
                       CASE WHEN ? THEN w.heap_bytes END AS heap_bytes,
                       CASE WHEN ? THEN w.goroutines END AS goroutines,
                       CASE WHEN ? AND w.last_seen > now()-interval '6 seconds' THEN w.go_installed END AS go_installed,
                       CASE WHEN ? AND w.last_seen > now()-interval '6 seconds' THEN w.docker_reachable END AS docker_reachable,
                       CASE WHEN ? AND w.last_seen > now()-interval '6 seconds' THEN w.cache_configured END AS cache_configured,
                       CASE WHEN r.job<>'worker-ci' OR ? OR b.source_id=ANY(?::text[]) THEN r.id END AS active_id,
                       w.last_seen > now()-interval '6 seconds' AS online
                FROM worker_node w LEFT JOIN job_run r ON w.name=r.worker_name AND r.status='RUNNING'
                LEFT JOIN ci_build b ON b.run_id=r.id
                ORDER BY w.name
                """,
                scope.admin(),
                scope.admin(),
                scope.admin(),
                scope.admin(),
                scope.admin(),
                scope.admin(),
                scope.admin(),
                scope.sources());
    }

    @Transactional
    public boolean setDraining(String name, boolean draining) {
        return db.update("UPDATE worker_node SET draining=? WHERE name=?", draining, name) == 1;
    }

    @Transactional
    public Assignment poll(Node node) {
        return poll(node, null);
    }

    @Transactional
    public Assignment poll(Node node, RemoteWorkers.Entry remote) {
        if (remote == null
                ? remotes.configured(node.getName())
                : !remote.name().equals(node.getName())
                        || !remote.platform().equals(node.getPlatform()))
            throw new IllegalArgumentException();
        String name = node.getName();
        if (!name.matches("[a-zA-Z0-9_-]{1,48}") || node.getPlatform().length() > 80)
            throw new IllegalArgumentException();
        // The row lock serializes admission with a concurrent drain until the claim commits.
        WorkerStats stats = node.getStats();
        boolean validStats = validSample(stats);
        boolean draining =
                Boolean.TRUE.equals(
                        db.queryForObject(
                                """
                                INSERT INTO worker_node(name,platform,go_max_procs,heap_bytes,goroutines,
                                    go_installed,docker_reachable,cache_configured)
                                VALUES (?,?,?,?,?,?,?,?)
                                ON CONFLICT(name) DO UPDATE SET last_seen=now(),platform=excluded.platform,
                                    go_max_procs=excluded.go_max_procs, heap_bytes=excluded.heap_bytes,
                                    goroutines=excluded.goroutines,go_installed=excluded.go_installed,
                                    docker_reachable=excluded.docker_reachable,cache_configured=excluded.cache_configured
                                RETURNING draining
                                """,
                                Boolean.class,
                                name,
                                node.getPlatform(),
                                validStats ? stats.getGoMaxProcs() : null,
                                validStats ? stats.getHeapBytes() : null,
                                validStats ? stats.getGoroutines() : null,
                                node.hasEnvironment()
                                        ? node.getEnvironment().getGoInstalled()
                                        : null,
                                node.hasEnvironment()
                                        ? node.getEnvironment().getDockerReachable()
                                        : null,
                                node.hasEnvironment()
                                        ? node.getEnvironment().getCacheConfigured()
                                        : null));
        if (draining) return Assignment.getDefaultInstance();
        if (Boolean.TRUE.equals(
                db.queryForObject(
                        """
                        SELECT EXISTS(SELECT 1 FROM job_run WHERE status='RUNNING' AND worker_name=?)
                        """,
                        Boolean.class,
                        name))) return Assignment.getDefaultInstance();
        UUID token = UUID.randomUUID();
        return queue.claimFor(
                        name,
                        token,
                        remote == null ? null : remote.platform(),
                        remote == null ? null : remote.sources().toArray(String[]::new),
                        remote == null ? null : remotes.poolGrants(remote.platform()))
                .map(
                        run -> {
                            boolean build = run.job().equals("worker-ci");
                            var assignment =
                                    Assignment.newBuilder()
                                            .setLease(
                                                    Lease.newBuilder()
                                                            .setWorker(name)
                                                            .setId(run.id())
                                                            .setToken(token.toString()))
                                            .setRemote(remote != null)
                                            .setJob(run.job())
                                            .setTimeoutMs(timeout);
                            if (build) {
                                db.queryForObject(
                                        "SELECT revision,source_id,branch,module_dir,image FROM"
                                                + " ci_build WHERE run_id=?",
                                        (rs, i) ->
                                                assignment
                                                        .setRevision(rs.getString(1))
                                                        .setSource(rs.getString(2))
                                                        .setTimeoutMs(
                                                                buildTimeouts.seconds(
                                                                                rs.getString(2))
                                                                        * 1000L)
                                                        .setBranch(rs.getString(3))
                                                        .setModuleDir(rs.getString(4))
                                                        .setImage(rs.getString(5)),
                                        run.id());
                            }
                            return assignment.build();
                        })
                .orElse(Assignment.getDefaultInstance());
    }

    private boolean validSample(WorkerStats stats) {
        return stats.getGoMaxProcs() > 0 && stats.getGoroutines() > 0 && stats.getHeapBytes() >= 0;
    }

    @Transactional
    public boolean heartbeat(Lease lease) {
        boolean valid =
                db.update(
                                """
                                UPDATE job_run SET lease_until=now()+interval '8 seconds'
                                WHERE id=? AND worker_name=? AND lease_token=? AND status='RUNNING' AND lease_until>now()
                                """,
                                lease.getId(),
                                lease.getWorker(),
                                UUID.fromString(lease.getToken()))
                        == 1;
        if (valid) {
            var stats = lease.getStats();
            if (validSample(stats))
                db.update(
                        "UPDATE worker_node SET"
                                + " last_seen=now(),go_max_procs=?,heap_bytes=?,goroutines=? WHERE"
                                + " name=?",
                        stats.getGoMaxProcs(),
                        stats.getHeapBytes(),
                        stats.getGoroutines(),
                        lease.getWorker());
            else
                db.update("UPDATE worker_node SET last_seen=now() WHERE name=?", lease.getWorker());
        }
        return valid;
    }

    @Transactional
    public boolean complete(Report report) {
        if (report.getOutputBytes().size() > 4096 || report.getElapsedMs() < 0)
            throw new IllegalArgumentException();
        Lease lease = report.getLease();
        if (!heartbeat(lease)) return false;
        String status =
                report.getTimedOut()
                        ? "TIMED_OUT"
                        : report.getExitCode() == 0 ? "SUCCEEDED" : "FAILED";
        if (status.equals("SUCCEEDED")) {
            var images =
                    db.queryForList(
                            "SELECT image FROM ci_build WHERE run_id=?",
                            String.class,
                            lease.getId());
            if (!images.isEmpty()) {
                boolean docker = !images.getFirst().isEmpty();
                String file = report.getArtifactName();
                boolean onlyTests =
                        docker
                                && file.isEmpty()
                                && report.getSha256().isEmpty()
                                && report.getArtifactSize() == 0;
                if (!onlyTests) {
                    if (docker != !file.isEmpty()
                            || (docker && !file.matches("[A-Za-z0-9_][A-Za-z0-9._-]{0,119}"))
                            || !report.getSha256().matches("[a-f0-9]{64}")
                            || report.getArtifactSize() <= 0
                            || report.getArtifactSize() > 64L * 1024 * 1024)
                        throw new IllegalArgumentException();
                    if (remotes.configured(lease.getWorker())) files.verify(report, docker);
                    db.update(
                            "UPDATE ci_build SET sha256=?,artifact_size=?,artifact_name=? WHERE"
                                    + " run_id=?",
                            report.getSha256(),
                            report.getArtifactSize(),
                            docker ? file : null,
                            lease.getId());
                }
            }
        }
        queue.finish(
                lease.getId(),
                new RunQueue.Result(
                        status,
                        report.getTimedOut() ? null : report.getExitCode(),
                        report.getElapsedMs(),
                        report.getOutput().replace("\u0000", "")));
        return true;
    }
}
