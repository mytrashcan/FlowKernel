package dev.flowkernel;

import static org.assertj.core.api.Assertions.assertThat;

import dev.flowkernel.rpc.*;

import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.concurrent.Executors;

@SpringBootTest(
        properties = {
            "flowkernel.dispatch=false",
            "spring.flyway.default-schema=flowkernel_test",
            "spring.datasource.hikari.schema=flowkernel_test"
        })
class QueueTest {
    @Autowired Schedules schedules;
    @Autowired RunQueue queue;
    @Autowired WorkerPool pool;
    @Autowired ProjectSecrets secrets;

    private java.util.Optional<RunQueue.Claim> claim() {
        return queue.claimFor(null, java.util.UUID.randomUUID());
    }

    @Autowired JdbcTemplate db;

    @BeforeEach
    void reset() {
        assertThat(db.queryForObject("select current_schema()", String.class))
                .isEqualTo("flowkernel_test");
        db.update("DELETE FROM flowkernel_test.job_run");
        db.update("DELETE FROM flowkernel_test.pipeline_run");
        db.update("DELETE FROM flowkernel_test.job_schedule");
        db.update("DELETE FROM flowkernel_test.worker_node");
    }

    @Test
    void drainKeepsTheLeaseAndLetsAnotherWorkerTakeQueuedJobs() {
        var first = Node.newBuilder().setName("first").setPlatform("linux/amd64").build();
        var second = first.toBuilder().setName("second").build();
        assertThat(pool.setDraining("unknown", true)).isFalse();
        queue.submit("success");
        var active = pool.poll(first).getLease();
        assertThat(pool.setDraining("first", true)).isTrue();
        assertThat(pool.heartbeat(active)).isTrue();
        assertThat(pool.complete(Report.newBuilder().setLease(active).build())).isTrue();
        long next = queue.submit("inventory").orElseThrow();
        assertThat(pool.poll(first).hasLease()).isFalse();
        assertThat(pool.poll(second).getLease().getId()).isEqualTo(next);
        long last = queue.submit("success").orElseThrow();
        assertThat(pool.poll(first).hasLease()).isFalse();
        assertThat(pool.setDraining("first", false)).isTrue();
        assertThat(pool.poll(first).getLease().getId()).isEqualTo(last);
    }

    @Test
    void fifoAndCancellation() {
        assertThat(queue.submit("invalid")).isEmpty();
        long first = queue.submit("inventory").orElseThrow();
        long second = queue.submit("slow").orElseThrow();
        assertThat(claim().orElseThrow().id()).isEqualTo(first);
        assertThat(queue.cancel(first)).isFalse();
        assertThat(queue.cancel(second)).isTrue();
        assertThat(claim()).isEmpty();
    }

    @Test
    void competingConsumers() throws Exception {
        queue.submit("success");
        try (var pool = Executors.newFixedThreadPool(2)) {
            var a = pool.submit(this::claim);
            var b = pool.submit(this::claim);
            assertThat(a.get().isPresent()).isNotEqualTo(b.get().isPresent());
        }
    }

    @Test
    void interruptedRunIsNotRetried() {
        long id = queue.submit("slow").orElseThrow();
        claim();
        db.update("UPDATE job_run SET lease_until=now()-interval '2 minutes' WHERE id=?", id);
        queue.recover();
        assertThat(queue.find(id).orElseThrow()).containsEntry("status", "INTERRUPTED");
        assertThat(claim()).isEmpty();
    }

    @Test
    void workerOutcomes() throws Exception {
        String token = java.util.UUID.randomUUID().toString();
        var dispatcher = new Dispatcher(queue, pool, secrets, 0, token);
        dispatcher.start();
        var builder = new ProcessBuilder(System.getenv("FLOWKERNEL_WORKER"), "serve", "test-node");
        builder.environment().put("FLOWKERNEL_GRPC", "127.0.0.1:" + dispatcher.port());
        builder.environment().put("FLOWKERNEL_TOKEN", token);
        Process worker = builder.redirectError(ProcessBuilder.Redirect.INHERIT).start();
        try {
            for (String[] pair :
                    new String[][] {
                        {"slow", "TIMED_OUT"},
                        {"failure", "FAILED"},
                        {"success", "SUCCEEDED"},
                        {"inventory", "SUCCEEDED"}
                    }) {
                long id = queue.submit(pair[0]).orElseThrow();
                long deadline = System.nanoTime() + 8_000_000_000L;
                while (System.nanoTime() < deadline
                        && queue.find(id).orElseThrow().get("finished_at") == null)
                    Thread.sleep(75);
                assertThat(queue.find(id).orElseThrow())
                        .containsEntry("status", pair[1])
                        .containsEntry("worker_name", "test-node")
                        .doesNotContainKey("lease_token");
            }
        } finally {
            worker.destroyForcibly().waitFor();
            dispatcher.stop();
        }
    }

    @Test
    void expiredAndForgedReportsCannotCommit() {
        var node = Node.newBuilder().setName("one").build();
        long id = queue.submit("inventory").orElseThrow();
        queue.submit("success");
        var lease = pool.poll(node).getLease();
        assertThat(pool.poll(node).hasLease()).isFalse();
        assertThat(pool.heartbeat(lease)).isTrue();
        var forged = lease.toBuilder().setToken(java.util.UUID.randomUUID().toString()).build();
        assertThat(pool.complete(Report.newBuilder().setLease(forged).build())).isFalse();
        db.update("UPDATE job_run SET lease_until=now()-interval '1 second' WHERE id=?", id);
        assertThat(pool.complete(Report.newBuilder().setLease(lease).build())).isFalse();
        queue.recover();
        assertThat(queue.find(id).orElseThrow()).containsEntry("status", "INTERRUPTED");
        assertThat(pool.poll(node).hasLease()).isTrue();
    }

    @Test
    void priorityBeforeFifo() {
        long low = queue.submit("slow", 0, 0).orElseThrow();
        long urgent = queue.submit("inventory", 2, 0).orElseThrow();
        assertThat(claim().orElseThrow().id()).isEqualTo(urgent);
        assertThat(claim().orElseThrow().id()).isEqualTo(low);
    }

    @Test
    void delayedRetryIsBoundedAndIdempotent() {
        var failed = new RunQueue.Result("FAILED", 1, 10, "failure");
        long id = queue.submit("failure", 2, 1).orElseThrow();
        claim();
        queue.finish(id, failed);
        queue.finish(id, failed);
        assertThat(queue.recent()).hasSize(2);
        assertThat(claim()).isEmpty();
        db.update("UPDATE job_run SET available_at=now() WHERE retry_of=?", id);
        var retry = claim().orElseThrow();
        assertThat(queue.find(retry.id()).orElseThrow()).containsEntry("retry_of", id);
        queue.finish(retry.id(), failed);
        assertThat(queue.recent()).hasSize(2);
    }

    @Test
    void cronUsesSeoulAndRejectsInvalidInput() {
        var now = java.time.Instant.parse("2026-01-01T00:00:00Z");
        assertThat(new Schedules(db, "Asia/Seoul").next("0 30 9 * * *", now).toInstant())
                .isEqualTo(now.plusSeconds(1800));
        Assertions.assertThrows(
                org.springframework.web.server.ResponseStatusException.class,
                () -> schedules.create("inventory", "bad", 1, 1));
        Assertions.assertThrows(
                org.springframework.web.server.ResponseStatusException.class,
                () -> queue.submit("success", 3, 0));
    }

    @Test
    void configuredZoneControlsCronAndRejectsUnknownIds() {
        var utc = new Schedules(db, "UTC");
        var now = java.time.Instant.parse("2026-01-01T00:00:00Z");
        assertThat(utc.next("0 30 9 * * *", now).toInstant()).isEqualTo(now.plusSeconds(34200));
        assertThat(
                        Assertions.assertThrows(
                                IllegalArgumentException.class,
                                () -> new Schedules(db, "Bad/Zone")))
                .hasMessageContaining("FLOWKERNEL_TIMEZONE");
        long id = utc.create("inventory", "0 30 9 * * *", 1, 0);
        db.update("UPDATE job_schedule SET next_at=now()+interval '2 days' WHERE id=?", id);
        utc.alignFutureSchedules();
        assertThat(
                        db.queryForObject(
                                "SELECT (next_at AT TIME ZONE 'UTC')::time::text FROM job_schedule"
                                        + " WHERE id=?",
                                String.class,
                                id))
                .isEqualTo("09:30:00");
        utc.change(id, "pause");
        utc.alignFutureSchedules();
        assertThat(
                        db.queryForObject(
                                "SELECT next_at IS NULL FROM job_schedule WHERE id=?",
                                Boolean.class,
                                id))
                .isTrue();
    }

    @Test
    void concurrentPollsCoalesceMissedRuns() throws Exception {
        long id = schedules.create("inventory", "0 0 9 * * *", 2, 1);
        db.update("UPDATE job_schedule SET next_at=now()-interval '3 days' WHERE id=?", id);
        try (var pool = Executors.newFixedThreadPool(2)) {
            var a = pool.submit(schedules::dispatchDue);
            var b = pool.submit(schedules::dispatchDue);
            a.get();
            b.get();
        }
        assertThat(queue.recent()).hasSize(1);
        assertThat(queue.recent().getFirst()).containsEntry("schedule_id", id);
        schedules.change(id, "pause");
        assertThat(schedules.list().getFirst().get("next_at")).isNull();
        schedules.change(id, "resume");
        assertThat(schedules.list().getFirst().get("next_at")).isNotNull();
        schedules.change(id, "remove");
        assertThat(schedules.list()).isEmpty();
        assertThat(queue.recent()).hasSize(1);
    }

    @Test
    void remoteBuildRequiresMatchingIdentityPlatformAndProject(
            @org.junit.jupiter.api.io.TempDir java.nio.file.Path temp) throws Exception {
        var file = temp.resolve("workers.json");
        String token = java.util.UUID.randomUUID().toString();
        String hash =
                java.util.HexFormat.of()
                        .formatHex(
                                java.security.MessageDigest.getInstance("SHA-256")
                                        .digest(token.getBytes()));
        java.nio.file.Files.writeString(
                file,
                """
                [{"name":"edge","platform":"linux/arm64","sources":["reports"],"tokenSha256":"%s"}]
                """
                        .formatted(hash));
        var registry = new RemoteWorkers(file.toString());
        var entry = registry.authenticate(token);
        assertThat(registry.authenticate("invalid")).isNull();
        assertThat(entry).isEqualTo(registry.target("edge", "reports"));
        var node = Node.newBuilder().setName("edge").setPlatform("linux/arm64").build();
        Assertions.assertThrows(
                IllegalArgumentException.class,
                () -> pool.poll(node.toBuilder().setPlatform("linux/amd64").build(), entry));
        Assertions.assertThrows(
                IllegalArgumentException.class,
                () -> pool.poll(node.toBuilder().setName("beta").build(), entry));
        long id =
                db.queryForObject(
                        "INSERT INTO job_run(job) VALUES ('worker-ci') RETURNING id", Long.class);
        db.update(
                """
                INSERT INTO ci_build(run_id,revision,source_id,target_worker,target_platform)
                VALUES (?,repeat('a',40),'reports','edge','linux/arm64')
                """,
                id);
        assertThat(claim()).isEmpty();
        assertThat(
                        queue.claimFor(
                                "edge",
                                java.util.UUID.randomUUID(),
                                "linux/arm64",
                                new String[] {"other"}))
                .isEmpty();
        var assignment = pool.poll(node, entry);
        assertThat(assignment.getRemote()).isTrue();
        var lease = assignment.getLease();
        assertThat(lease.getId()).isEqualTo(id);
        var files = new WorkerFiles(db, ".", temp.toString());
        var chunk =
                UploadChunk.newBuilder()
                        .setLease(lease)
                        .setKind(UploadChunk.Kind.ARTIFACT)
                        .setData(com.google.protobuf.ByteString.copyFromUtf8("result"))
                        .build();
        files.upload(chunk);
        files.cleanUploads();
        var path = temp.resolve(Long.toString(id)).resolve(Builds.FILE);
        assertThat(path).exists();
        files.upload(chunk);
        assertThat(path).hasSize(6);
        int max = WorkerFiles.ARTIFACT_CHUNK_BYTES;
        var payload = com.google.protobuf.ByteString.copyFrom(new byte[max + 1]);
        var oversizedLog =
                chunk.toBuilder()
                        .setKind(UploadChunk.Kind.LOG)
                        .setData(payload.substring(0, 256 * 1024 + 1))
                        .build();
        var oversized = chunk.toBuilder().setOffset(6).setData(payload).build();
        Assertions.assertThrows(IllegalArgumentException.class, () -> files.upload(oversizedLog));
        Assertions.assertThrows(IllegalArgumentException.class, () -> files.upload(oversized));
        var conflict =
                chunk.toBuilder()
                        .setData(com.google.protobuf.ByteString.copyFromUtf8("change"))
                        .build();
        Assertions.assertThrows(IllegalArgumentException.class, () -> files.upload(conflict));
        var bad =
                Report.newBuilder()
                        .setLease(lease)
                        .setArtifactSize(6)
                        .setSha256("a".repeat(64))
                        .build();
        Assertions.assertThrows(IllegalArgumentException.class, () -> files.verify(bad, false));
        var large = oversized.toBuilder().setData(payload.substring(0, max)).build();
        files.upload(large);
        files.upload(large);
        assertThat(path).hasSize(6 + WorkerFiles.ARTIFACT_CHUNK_BYTES);
        db.update("UPDATE job_run SET lease_until=now()-interval '1 second' WHERE id=?", id);
        queue.recover();
        Assertions.assertThrows(IllegalArgumentException.class, () -> files.upload(large));
        assertThat(pool.complete(bad)).isFalse();
        files.cleanUploads();
        assertThat(path).doesNotExist();
        assertThat(queue.find(id).orElseThrow()).containsEntry("status", "INTERRUPTED");
    }

    @Test
    void oneUndeletableUploadDoesNotBlockOtherRuns(
            @org.junit.jupiter.api.io.TempDir java.nio.file.Path temp) throws Exception {
        var files = new WorkerFiles(db, ".", temp.toString());
        var markers = java.nio.file.Files.createDirectory(temp.resolve(".uploads"));
        long one = pooledBuild(false), two = pooledBuild(false);
        for (long id : java.util.List.of(one, two)) {
            db.update("UPDATE job_run SET status='INTERRUPTED',finished_at=now() WHERE id=?", id);
            java.nio.file.Files.createFile(markers.resolve(Long.toString(id)));
            java.nio.file.Files.createDirectory(temp.resolve(Long.toString(id)));
        }
        var blocked = temp.resolve(Long.toString(one)).resolve("artifact.bin");
        java.nio.file.Files.createDirectory(blocked);
        var child = java.nio.file.Files.createFile(blocked.resolve("lock"));
        var removable =
                java.nio.file.Files.createFile(
                        temp.resolve(Long.toString(two)).resolve("artifact.bin"));
        files.cleanUploads();
        assertThat(removable).doesNotExist();
        assertThat(markers.resolve(Long.toString(two))).doesNotExist();
        assertThat(markers.resolve(Long.toString(one))).exists();
        java.nio.file.Files.delete(child);
        files.cleanUploads();
        assertThat(markers.resolve(Long.toString(one))).doesNotExist();
    }

    private long pooledBuild(boolean retry) {
        return db.queryForObject(
                """
                WITH queued AS (INSERT INTO job_run(job,retries) VALUES ('worker-ci',?) RETURNING id)
                INSERT INTO ci_build(run_id,revision,source_id,branch,module_dir,image,target_platform)
                SELECT id,repeat('b',40),'reports','release','app','test:1','linux/arm64' FROM queued RETURNING run_id
                """,
                Long.class,
                retry ? 1 : 0);
    }

    private Assignment pollRemote(String name, String platform, String source) {
        var entry = new RemoteWorkers.Entry(name, platform, "", java.util.List.of(source), false);
        return pool.poll(Node.newBuilder().setName(name).setPlatform(platform).build(), entry);
    }

    @Test
    void poolDispatchesOnlyToIdleEligibleWorkers() {
        long first = pooledBuild(true), second = pooledBuild(false);
        assertThat(claim()).isEmpty();
        assertThat(pollRemote("wrong", "linux/amd64", "reports").hasLease()).isFalse();
        assertThat(pollRemote("other", "linux/arm64", "ledger").hasLease()).isFalse();
        var lease = pollRemote("edge1", "linux/arm64", "reports").getLease();
        assertThat(lease.getId()).isEqualTo(first);
        assertThat(pollRemote("edge1", "linux/arm64", "reports").hasLease()).isFalse();
        assertThat(pollRemote("edge2", "linux/arm64", "reports").getLease().getId())
                .isEqualTo(second);
        assertThat(pool.complete(Report.newBuilder().setLease(lease).setExitCode(1).build()))
                .isTrue();
        assertThat(queue.recent()).hasSize(2);
        assertThat(queue.find(first).orElseThrow()).containsEntry("status", "FAILED");
    }

    private long losePoolLease() {
        long id = pooledBuild(true);
        assertThat(pollRemote("original", "linux/arm64", "reports").getLease().getId())
                .isEqualTo(id);
        db.update("UPDATE job_run SET lease_until=now()-interval '1 second' WHERE id=?", id);
        queue.recover();
        return db.queryForObject("SELECT id FROM job_run WHERE retry_of=?", Long.class, id);
    }

    private java.util.Optional<RunQueue.Claim> reclaim(String... grants) {
        return queue.claimFor(
                "original",
                java.util.UUID.randomUUID(),
                "linux/arm64",
                new String[] {"reports"},
                grants);
    }

    @Test
    void prefersAnIdlePeerWithoutBlockingOtherWork() {
        pollRemote("peer", "linux/arm64", "reports");
        long replacement = losePoolLease();
        long ordinary = pooledBuild(false);
        assertThat(reclaim("peer:reports").orElseThrow().id()).isEqualTo(ordinary);
        assertThat(pollRemote("peer", "linux/arm64", "reports").getLease().getId())
                .isEqualTo(replacement);
    }

    @Test
    void replacementCanFallBackAfterOneSecond() {
        pollRemote("peer", "linux/arm64", "reports");
        long replacement = losePoolLease();
        assertThat(reclaim("peer:reports")).isEmpty();
        db.update(
                "UPDATE job_run SET created_at=now()-interval '2 seconds' WHERE id=?", replacement);
        assertThat(reclaim("peer:reports").orElseThrow().id()).isEqualTo(replacement);
    }

    @Test
    void drainingOrUnrelatedPeerDoesNotDelayReplacement() {
        pollRemote("other", "linux/arm64", "ledger");
        pollRemote("peer", "linux/arm64", "reports");
        pool.setDraining("peer", true);
        long replacement = losePoolLease();
        assertThat(reclaim("peer:reports", "other:ledger").orElseThrow().id())
                .isEqualTo(replacement);
    }

    @Test
    void expiredPoolLeaseCreatesOnlyOneFreshAttempt() throws Exception {
        long first = pooledBuild(true);
        var old = pollRemote("edge1", "linux/arm64", "reports").getLease();
        db.update("UPDATE job_run SET lease_until=now()-interval '1 second' WHERE id=?", first);
        try (var threads = Executors.newFixedThreadPool(2)) {
            var a = threads.submit(queue::recover);
            var b = threads.submit(queue::recover);
            a.get();
            b.get();
        }
        assertThat(pool.heartbeat(old)).isFalse();
        assertThat(pool.complete(Report.newBuilder().setLease(old).build())).isFalse();
        assertThat(queue.recent()).hasSize(2);
        assertThat(claim()).isEmpty();
        var next = pollRemote("edge2", "linux/arm64", "reports");
        assertThat(next.getRemote()).isTrue();
        assertThat(next.getRevision()).isEqualTo("b".repeat(40));
        assertThat(next.getBranch()).isEqualTo("release");
        assertThat(next.getImage()).isEqualTo("test:1");
        assertThat(next.getModuleDir()).isEqualTo("app");
        assertThat(next.getLease().getToken()).isNotEqualTo(old.getToken());
        long second = next.getLease().getId();
        assertThat(queue.find(second).orElseThrow()).containsEntry("retry_of", first);
        db.update("UPDATE job_run SET lease_until=now()-interval '1 second' WHERE id=?", second);
        queue.recover();
        assertThat(queue.recent()).hasSize(2);
        assertThat(queue.find(second).orElseThrow()).containsEntry("status", "INTERRUPTED");
    }

    @Test
    void rejectAnonymousPoll() throws Exception {
        var server =
                new Dispatcher(queue, pool, secrets, 0, java.util.UUID.randomUUID().toString());
        server.start();
        var channel =
                io.grpc.ManagedChannelBuilder.forAddress("127.0.0.1", server.port())
                        .usePlaintext()
                        .build();
        try {
            var stub =
                    ControlPlaneGrpc.newBlockingStub(channel)
                            .withDeadlineAfter(3, java.util.concurrent.TimeUnit.SECONDS);
            var error =
                    Assertions.assertThrows(
                            io.grpc.StatusRuntimeException.class,
                            () -> stub.poll(Node.newBuilder().setName("anonymous").build()));
            assertThat(error.getStatus().getCode()).isEqualTo(io.grpc.Status.Code.UNAUTHENTICATED);
            assertThat(pool.nodes()).isEmpty();
        } finally {
            channel.shutdownNow();
            server.stop();
        }
    }
}
