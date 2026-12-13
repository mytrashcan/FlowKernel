package dev.flowkernel;

import static org.assertj.core.api.Assertions.*;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;

import java.nio.file.*;
import java.util.*;

@SpringBootTest(
        properties = {
            "flowkernel.dispatch=false",
            "spring.flyway.default-schema=flowkernel_test",
            "spring.datasource.hikari.schema=flowkernel_test"
        })
class RetentionTest {
    @Autowired JdbcTemplate db;
    @Autowired TransactionTemplate tx;
    @TempDir Path temp;
    Builds builds;
    BuildRetention retention;
    final String source = "flowkernel";

    @BeforeEach
    void setup() {
        assertThat(db.queryForObject("SELECT current_schema()", String.class))
                .isEqualTo("flowkernel_test");
        reset();
        builds = new Builds(db, ".", temp.toString(), "");
        retention = new BuildRetention(db, builds, tx);
    }

    @AfterEach
    void reset() {
        db.update("DELETE FROM flowkernel_test.job_run");
        db.update("DELETE FROM flowkernel_test.build_retention");
    }

    long fixture(String status, int days, boolean docker) throws Exception {
        long id =
                db.queryForObject(
                        """
                        INSERT INTO job_run(job,status,finished_at) VALUES ('worker-ci',?,now()-?*interval '24 hours') RETURNING id
                        """,
                        Long.class,
                        status,
                        days);
        boolean binary = status.equals("SUCCEEDED");
        db.update(
                """
                INSERT INTO ci_build(run_id,revision,sha256,artifact_size,image,artifact_name)
                VALUES (?,repeat('0',40),?,?,?,?)
                """,
                id,
                binary ? "a".repeat(64) : null,
                binary ? 4L : null,
                docker ? "demo:1" : "",
                docker ? "app" : null);
        Path dir = Files.createDirectories(builds.logs(id).getParent());
        Files.writeString(builds.logs(id), "log");
        Files.writeString(dir.resolve("steps.json"), "[]");
        if (binary) Files.writeString(dir.resolve(docker ? "artifact.bin" : Builds.FILE), "data");
        return id;
    }

    @Test
    void previewIsReadOnlyAndExecutionPreservesHistoryAndLatestSuccess() throws Exception {
        long old = fixture("SUCCEEDED", 90, true);
        long latest = fixture("SUCCEEDED", 80, false);
        long failed = fixture("FAILED", 70, false);
        long queued = fixture("QUEUED", 100, false);
        long running = fixture("RUNNING", 100, false);
        long other = fixture("SUCCEEDED", 100, false);
        db.update("UPDATE ci_build SET source_id='other' WHERE run_id=?", other);
        assertThat(retention.policy(source).enabled()).isFalse();
        retention.automatic(source);
        var policy = new BuildRetention.Policy(30, 14, 1, false, 0);
        var plan = retention.preview(source, policy);
        assertThat(plan.items()).extracting(BuildRetention.Item::id).containsExactly(old, latest);
        assertThat(plan.bytes()).isEqualTo(10);
        assertThat(builds.logs(old)).exists();
        var saved = retention.save(source, policy, plan.token());
        assertThatThrownBy(() -> retention.save(source, policy, plan.token()))
                .hasMessageContaining("409");
        assertThatThrownBy(() -> retention.run(source, plan.token(), "admin"))
                .hasMessageContaining("409");
        var reviewed = retention.preview(source, saved);
        Files.writeString(builds.logs(old), "new log");
        assertThatThrownBy(() -> retention.run(source, reviewed.token(), "admin"))
                .hasMessageContaining("409");
        var result = retention.run(source, retention.preview(source, saved).token(), "admin");
        assertThat(result).isEqualTo(new BuildRetention.Result(2, 0, 14));
        assertThat(builds.logs(old)).doesNotExist();
        assertThat(builds.logs(old).resolveSibling("artifact.bin")).doesNotExist();
        assertThat(builds.logs(old).resolveSibling("steps.json")).exists();
        assertThat(builds.logs(latest).resolveSibling(Builds.FILE)).exists();
        assertThat(builds.logs(latest)).doesNotExist();
        for (long id : List.of(failed, queued, running, other))
            assertThat(builds.logs(id)).exists();
        assertThatThrownBy(() -> builds.requireLog(old)).hasMessageContaining("410");
        assertThatThrownBy(() -> builds.artifact(old, (input, size) -> fail("expired")))
                .hasMessageContaining("410");
        assertThat(retention.preview(source, saved).items()).isEmpty();
        assertThat(builds.recent()).hasSize(6);
        assertThat(
                        db.queryForObject(
                                "SELECT sha256 FROM ci_build WHERE run_id=?", String.class, old))
                .isEqualTo("a".repeat(64));
    }

    @Test
    void automaticSweepRetriesInterruptedDeletionAndNeverRecurses() throws Exception {
        long old = fixture("SUCCEEDED", 100, false);
        long recent = fixture("SUCCEEDED", 1, false);
        Path path = builds.logs(old).resolveSibling(Builds.FILE);
        Files.delete(path);
        Files.createDirectory(path);
        Path marker = Files.writeString(path.resolve("keep"), "keep");
        var policy = new BuildRetention.Policy(0, 5, 1, true, 0);
        var plan = retention.preview(source, policy);
        assertThat(plan.items().getFirst().blocked()).isTrue();
        var saved = retention.save(source, policy, plan.token());
        new RetentionController(retention, builds, false).sweep();
        builds.requireLog(old);
        assertThat(
                        db.queryForObject(
                                "SELECT artifact_pending FROM ci_build WHERE run_id=?",
                                Boolean.class,
                                old))
                .isFalse();
        new RetentionController(retention, builds, true).sweep();
        assertThat(marker).hasContent("keep");
        assertThat(
                        db.queryForObject(
                                "SELECT artifact_pending FROM ci_build WHERE run_id=?",
                                Boolean.class,
                                old))
                .isTrue();
        Files.move(path, path.resolveSibling("backup"));
        Files.writeString(path, "data");
        new BuildRetention(db, builds, tx).automatic(source);
        assertThat(path).doesNotExist();
        assertThat(builds.logs(old)).exists();
        assertThat(builds.logs(recent).resolveSibling(Builds.FILE)).exists();
        assertThat(retention.preview(source, saved).items()).isEmpty();
        assertThat(
                        db.queryForObject(
                                "SELECT count(*) FROM audit_event WHERE actor='system:retention'"
                                        + " AND response_code=207",
                                Integer.class))
                .isPositive();
    }

    @Test
    void batchLimitAndIndependentAges() throws Exception {
        var policy = new BuildRetention.Policy(5, 0, 1, true, 0);
        for (int i = 0; i < 102; i++) fixture("FAILED", 10, false);
        long recent = fixture("FAILED", 2, false);
        long protectedFile = fixture("SUCCEEDED", 90, false);
        var first = retention.preview(source, policy);
        assertThat(first.items()).hasSize(100);
        assertThat(first.more()).isTrue();
        var saved = retention.save(source, policy, first.token());
        retention.automatic(source);
        assertThat(retention.preview(source, saved).items()).hasSize(3);
        retention.automatic(source);
        assertThat(retention.preview(source, saved).items()).isEmpty();
        assertThat(builds.logs(recent)).exists();
        assertThat(builds.logs(protectedFile).resolveSibling(Builds.FILE)).exists();
        for (var invalid :
                List.of(
                        new BuildRetention.Policy(-1, 0, 1, false, 1),
                        new BuildRetention.Policy(1, 1, 0, true, 1),
                        new BuildRetention.Policy(0, 0, 1, true, 1),
                        new BuildRetention.Policy(1, 3651, 1, true, 1)))
            assertThatThrownBy(() -> retention.preview(source, invalid))
                    .isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(() -> retention.policy("../other")).hasMessageContaining("404");
    }

    @Test
    @org.junit.jupiter.api.condition.EnabledOnOs(org.junit.jupiter.api.condition.OS.LINUX)
    void cleanupDoesNotFollowLinkedRunDirectoriesOrFiles() throws Exception {
        long dir = fixture("FAILED", 20, false);
        long file = fixture("FAILED", 19, false);
        fixture("FAILED", 1, false);
        Path outside = Files.createTempDirectory(temp, "private");
        Path protectedFile = Files.writeString(outside.resolve("build.log"), "keep");
        Path run = builds.logs(dir).getParent();
        Files.move(run, temp.resolve("original"));
        Files.createSymbolicLink(run, outside);
        Files.delete(builds.logs(file));
        Files.createSymbolicLink(builds.logs(file), protectedFile);
        var policy = new BuildRetention.Policy(2, 0, 1, true, 0);
        var plan = retention.preview(source, policy);
        assertThat(plan.items()).hasSize(2).allMatch(BuildRetention.Item::blocked);
        retention.save(source, policy, plan.token());
        retention.automatic(source);
        assertThat(protectedFile).hasContent("keep");
        assertThat(run).isSymbolicLink();
        assertThat(builds.logs(file)).isSymbolicLink();
    }
}
