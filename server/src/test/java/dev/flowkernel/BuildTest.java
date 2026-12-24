package dev.flowkernel;

import static org.assertj.core.api.Assertions.*;

import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;

import java.nio.file.*;
import java.security.*;
import java.util.*;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

@SpringBootTest(
        properties = {
            "flowkernel.dispatch=false",
            "FLOWKERNEL_BUILD_TIMEOUTS=demo=420,flowkernel=360",
            "spring.flyway.default-schema=flowkernel_test",
            "spring.datasource.hikari.schema=flowkernel_test"
        })
class BuildTest {
    @Autowired Builds builds;
    @Autowired ProjectAccess projects;
    @Autowired RunQueue queue;
    @Autowired Pipelines pipelines;
    @Autowired JdbcTemplate db;
    @org.junit.jupiter.api.io.TempDir Path temp;

    @BeforeEach
    void reset() {
        assertThat(db.queryForObject("SELECT current_schema()", String.class))
                .isEqualTo("flowkernel_test");
        db.update("DELETE FROM flowkernel_test.job_run");
    }

    @Test
    void pinnedRevisionAndDedicatedRoute() {
        assertThat(queue.submit("worker-ci")).isEmpty();
        assertThatThrownBy(
                        () -> pipelines.validate("name: demo\nsteps:\n  build: {job: worker-ci}"))
                .isInstanceOf(PipelineSpec.Invalid.class);
        assertThatThrownBy(() -> builds.submit("0".repeat(40), null))
                .isInstanceOf(ResponseStatusException.class);
        assertThat(builds.recent()).isEmpty();
    }

    @Autowired org.springframework.transaction.support.TransactionTemplate transactions;

    @Test
    void onlyOlderWebhookBuildsOnTheSameBranchAreCancelled() throws Exception {
        Path config = temp.resolve("hooks.json");
        Files.writeString(
                config,
                """
                [{"source":"flowkernel","repository":"team/system","push":["main"],
                  "secret":"%s","cancelPrevious":true}]
                """
                        .formatted(UUID.randomUUID()));
        var hooks = new GitHubHooks(db, builds, projects, new RemoteWorkers(""), config.toString());
        var worker = new GitHubDeliveryWorker(db, builds, hooks, transactions);
        String head = builds.head(), older = "1".repeat(40);
        var source = builds.sources().source("flowkernel");
        long manual = builds.enqueue(source, older, null);
        long queued = builds.enqueue(source, older, null);
        long parallel = builds.enqueue(source, older, null);
        long current = builds.enqueue(source, head, null);
        for (long id : List.of(queued, parallel, current)) {
            db.update(
                    """
                    INSERT INTO github_delivery(source_id,delivery,payload_hash,repository,event,branch,revision,run_id,state)
                    VALUES ('flowkernel',?,?,'team/system','push',?,?,?,'SUBMITTED')
                    """,
                    UUID.randomUUID(),
                    Long.toString(id),
                    id == parallel ? "other" : "main",
                    id == current ? head : older,
                    id);
        }
        db.update(
                """
                INSERT INTO github_delivery(source_id,delivery,payload_hash,repository,event,branch,revision)
                VALUES ('flowkernel',?,?,'team/system','push','main',?)
                """,
                UUID.randomUUID(),
                UUID.randomUUID().toString(),
                head);
        worker.drain();
        worker.drain();
        assertThat(builds.status(queued)).isEqualTo("CANCELLED");
        assertThat(builds.status(manual)).isEqualTo("QUEUED");
        assertThat(builds.status(parallel)).isEqualTo("QUEUED");
        assertThat(builds.status(current)).isEqualTo("QUEUED");
        assertThat(builds.recent()).hasSize(5);
    }

    @Test
    void webhookPoolsRequireAnAuthorizedSourceAndPreservePrIdentityOnRetry() throws Exception {
        Path registry = temp.resolve("workers.json");
        Files.writeString(
                registry,
                """
                 [{"name":"edge","platform":"linux/arm64","sources":["flowkernel"],"tokenSha256":"%s"}]
                """
                        .formatted("a".repeat(64)));
        var workers = new RemoteWorkers(registry.toString());
        Path config = temp.resolve("hooks.json");
        String hook =
                """
                [{"source":"flowkernel","repository":"team/system","push":["main"],
                  "secret":"%s","platform":"linux/arm64","retryLostLease":true}]
                """
                        .formatted(UUID.randomUUID());
        Files.writeString(config, hook);
        assertThatThrownBy(
                        () ->
                                new GitHubHooks(
                                        db,
                                        builds,
                                        projects,
                                        new RemoteWorkers(""),
                                        config.toString()))
                .isInstanceOf(IllegalArgumentException.class);
        var hooks = new GitHubHooks(db, builds, projects, workers, config.toString());
        String head = builds.head();
        db.update(
                """
                INSERT INTO github_delivery(source_id,delivery,payload_hash,repository,event,branch,revision)
                VALUES ('flowkernel',?,?,'team/system','push','main',?)
                """,
                UUID.randomUUID(),
                UUID.randomUUID().toString(),
                head);
        new GitHubDeliveryWorker(db, builds, hooks, transactions).drain();
        assertThat(queue.claimFor("local", UUID.randomUUID())).isEmpty();
        assertThat(
                        queue.claimFor(
                                "wrong", UUID.randomUUID(), "linux/arm64", new String[] {"other"}))
                .isEmpty();
        assertThat(
                        queue.claimFor(
                                "wrong",
                                UUID.randomUUID(),
                                "linux/amd64",
                                new String[] {"flowkernel"}))
                .isEmpty();
        var node =
                dev.flowkernel.rpc.Node.newBuilder()
                        .setName("edge")
                        .setPlatform("linux/arm64")
                        .build();
        var job = pool.poll(node, workers.target("edge", "flowkernel"));
        assertThat(job.getTimeoutMs()).isEqualTo(360000);
        assertThat(job.getRemote()).isTrue();
        long id = job.getLease().getId();
        db.update("UPDATE github_delivery SET event='pull_request',pr_number=4 WHERE run_id=?", id);
        db.update("UPDATE job_run SET lease_until=now()-interval '1 second' WHERE id=?", id);
        queue.recover();
        var replacement = builds.recent().getFirst();
        assertThat(replacement)
                .containsEntry("github_event", "pull_request")
                .containsEntry("retry_of", id)
                .containsEntry("revision", head)
                .containsEntry("target_platform", "linux/arm64")
                .containsEntry("attempt", 2);
        Files.writeString(config, hook.replace("linux/arm64", "bogus"));
        assertThatThrownBy(() -> new GitHubHooks(db, builds, projects, workers, config.toString()))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void signedPushIsIdempotent() throws Exception {
        String key = UUID.randomUUID().toString();
        var controller = new BuildController(builds, projects, key, "example/flowkernel");
        UUID delivery = UUID.randomUUID();
        byte[] data =
                ("""
                {"repository":{"full_name":"example/flowkernel"},"ref":"refs/heads/main","after":"%s"}
                """
                                .formatted(builds.head()))
                        .getBytes();
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key.getBytes(), "HmacSHA256"));
        String sig = "sha256=" + HexFormat.of().formatHex(mac.doFinal(data));
        assertThatThrownBy(() -> controller.github("push", delivery, "wrong", data))
                .isInstanceOf(ResponseStatusException.class);
        var first = controller.github("push", delivery, sig, data);
        assertThat(controller.github("push", delivery, sig, data)).isEqualTo(first);
        assertThat(builds.recent()).hasSize(1);
    }

    @Test
    void corruptBuildIsNotDownloadable() throws Exception {
        long id = builds.submit(builds.head(), null);
        var storage = new Builds(db, ".", temp.toString(), "");
        Path path = Files.createDirectories(temp.resolve("" + id)).resolve(Builds.FILE);
        Files.writeString(path, "linux arm64");
        String sha =
                HexFormat.of()
                        .formatHex(
                                MessageDigest.getInstance("SHA-256")
                                        .digest(Files.readAllBytes(path)));
        db.update(
                "UPDATE ci_build SET sha256=?,artifact_size=? WHERE run_id=?",
                sha,
                Files.size(path),
                id);
        assertThatThrownBy(() -> storage.artifact(id, (in, size) -> fail("Unverified data")))
                .isInstanceOf(ResponseStatusException.class);
        db.update("UPDATE job_run SET status='SUCCEEDED' WHERE id=?", id);
        byte[] original = Files.readAllBytes(path);
        storage.artifact(
                id,
                (input, size) -> {
                    assertThat(size).isEqualTo(original.length);
                    Files.writeString(path, "tamper_data");
                    assertThat(input.readAllBytes()).isEqualTo(original);
                });
        assertThatThrownBy(() -> storage.artifact(id, (in, size) -> fail("Unverified data")))
                .isInstanceOf(ResponseStatusException.class);
    }

    @Autowired WorkerPool pool;

    private void git(String... args) throws Exception {
        var command =
                new ArrayList<>(
                        List.of(
                                "git",
                                "-C",
                                temp.toString(),
                                "-c",
                                "user.name=Test",
                                "-c",
                                "user.email=test@localhost",
                                "-c",
                                "maintenance.auto=false",
                                "-c",
                                "commit.gpgsign=false"));
        command.addAll(List.of(args));
        var git =
                new ProcessBuilder(command).redirectError(ProcessBuilder.Redirect.INHERIT).start();
        if (!git.waitFor(30, java.util.concurrent.TimeUnit.SECONDS)) {
            git.destroyForcibly();
            fail("Git fixture timed out");
        }
        assertThat(git.exitValue()).isZero();
    }

    @Test
    void branchMovesAndPinnedCheckoutSurvives() throws Exception {
        git("init", "--quiet", "-b", "release/v1");
        git("commit", "--allow-empty", "-qm", "first");
        Path config =
                Files.writeString(
                        temp.resolve("sources.json"),
                        """
                        [{"id":"demo","origin":"%s","branch":"release/v1","module":"cmd/app"}]
                        """
                                .formatted(temp.toString().replace('\\', '/')));
        var service = new Builds(db, temp.toString(), temp.toString(), config.toString());
        assertThat(service.sources().list()).hasSize(2);
        assertThatThrownBy(() -> service.sources().head("unknown"))
                .isInstanceOf(ResponseStatusException.class);
        String first = service.sources().head("demo");
        git("commit", "--allow-empty", "-qm", "second");
        assertThatThrownBy(() -> service.submitSource("demo", first, null))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("409");
        assertThat(service.recent()).isEmpty();
        String revision = service.sources().head("demo");
        long id = service.submitSource("demo", revision, null);
        git("commit", "--allow-empty", "-qm", "third");
        service.submitSource("demo", service.sources().head("demo"), null);
        git("--git-dir=.git-cache/repo-demo.git", "cat-file", "-e", revision + "^{commit}");
        assertThat(service.recent("demo")).hasSize(2);
        assertThat(service.recent("flowkernel")).isEmpty();
        assertThat(service.filename(id)).isEqualTo("demo-linux-arm64-" + id);
        var job = pool.poll(dev.flowkernel.rpc.Node.newBuilder().setName("source-test").build());
        assertThat(job.getSource()).isEqualTo("demo");
        assertThat(job.getTimeoutMs()).isEqualTo(420000);
        assertThat(job.getRevision()).isEqualTo(revision);
        assertThat(job.getBranch()).isEqualTo("release/v1");
        assertThat(job.getModuleDir()).isEqualTo("cmd/app");
    }

    @Test
    void rejectsUnsafeOrAmbiguousConfiguration() throws Exception {
        String json =
                """
                {"id":"demo","origin":"https://example.org/team/app.git","branch":"main","module":"."}
                """;
        Path file = temp.resolve("sources.json");
        for (String invalid :
                List.of(
                        json + "," + json,
                        json.replace("demo", "flowkernel"),
                        json.replace("https://", "https://user:pass@"),
                        json.replace("https://", "http://"),
                        json.replace("main", "-option"),
                        json.replace("main", "../other"),
                        json.replace("demo", "../other"))) {
            Files.writeString(file, "[" + invalid + "]");
            assertThatThrownBy(() -> new GitSources(temp, temp, file.toString()))
                    .isInstanceOf(IllegalArgumentException.class);
        }
    }

    @Test
    void workflowMetadataAndTestOnlySuccess() throws Exception {
        String image = "node:22-bookworm-slim";
        long id = builds.submit(builds.head(), null);
        db.update("UPDATE ci_build SET image=?,source_id='site' WHERE run_id=?", image, id);
        var node = dev.flowkernel.rpc.Node.newBuilder().setName("docker-test").build();
        var job = pool.poll(node);
        assertThat(job.getImage()).isEqualTo(image);
        byte[] bytes = "<h1>OK</h1>".getBytes();
        String hash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        var report =
                dev.flowkernel.rpc.Report.newBuilder()
                        .setLease(job.getLease())
                        .setSha256(hash)
                        .setArtifactSize(bytes.length)
                        .setArtifactName("../index.html");
        assertThatThrownBy(() -> pool.complete(report.build()))
                .isInstanceOf(IllegalArgumentException.class);
        assertThat(pool.complete(report.setArtifactName("index.html").build())).isTrue();
        var storage = new Builds(db, ".", temp.toString(), "");
        Files.write(Files.createDirectories(temp.resolve("" + id)).resolve("artifact.bin"), bytes);
        assertThat(storage.filename(id)).isEqualTo("site-" + id + "-index.html");
        storage.artifact(id, (input, size) -> assertThat(input.readAllBytes()).isEqualTo(bytes));

        long checks = builds.submit(builds.head(), null);
        db.update("UPDATE ci_build SET image=? WHERE run_id=?", image, checks);
        var lease = pool.poll(node).getLease();
        assertThat(pool.complete(dev.flowkernel.rpc.Report.newBuilder().setLease(lease).build()))
                .isTrue();
        assertThat(storage.status(checks)).isEqualTo("SUCCEEDED");
        assertThatThrownBy(() -> storage.artifact(checks, (in, size) -> fail("No artifact")))
                .isInstanceOf(ResponseStatusException.class);
    }

    @Test
    void stepSnapshotsRecoverAfterWorkerLoss() throws Exception {
        long id = builds.submit(builds.head(), null);
        var storage = new Builds(db, ".", temp.toString(), "");
        var api = new BuildController(storage, projects, "", "");
        var admin =
                new org.springframework.security.authentication.TestingAuthenticationToken(
                        "admin", "", "ROLE_ADMIN");
        assertThat(api.steps(admin, id)).isEmpty();
        assertThatThrownBy(() -> api.steps(admin, -1)).isInstanceOf(ResponseStatusException.class);
        var job = pool.poll(dev.flowkernel.rpc.Node.newBuilder().setName("snapshot-test").build());
        assertThat(job.getLease().getId()).isEqualTo(id);
        Files.writeString(
                Files.createDirectories(temp.resolve("" + id)).resolve("steps.json"),
                """
                [
                  {"id":"prep","name":"Prepare","needs":[],"status":"SUCCEEDED","elapsedMs":24},
                  {"id":"test","name":"Test","needs":["prep"],"status":"RUNNING","elapsedMs":0},
                  {"id":"pack","name":"Pack","needs":["test"],"status":"WAITING","elapsedMs":0}
                ]
                """);
        assertThat(api.steps(admin, id))
                .extracting(BuildController.Step::status)
                .containsExactly("SUCCEEDED", "RUNNING", "WAITING");
        db.update("UPDATE job_run SET status='INTERRUPTED' WHERE id=?", id);
        var snapshot = api.steps(admin, id);
        assertThat(snapshot)
                .extracting(BuildController.Step::status)
                .containsExactly("SUCCEEDED", "INTERRUPTED", "SKIPPED");
        assertThat(snapshot.getFirst().elapsedMs()).isEqualTo(24);
        assertThat(snapshot.getLast().needs()).containsExactly("test");
    }

    @Test
    void encryptedSecretsRequireMatchingDockerLease() throws Exception {
        String key = "ca".repeat(32), value = UUID.randomUUID().toString();
        Path config =
                Files.writeString(
                        temp.resolve("sources.json"),
                        """
                        [{"id":"demo","origin":"https://example.org/repo.git","branch":"main","module":".","image":"demo:1"}]
                        """);
        var storage = new Builds(db, ".", temp.toString(), config.toString());
        var secrets = new ProjectSecrets(db, storage, key);
        db.update("DELETE FROM flowkernel_test.project_secret");
        assertThatThrownBy(() -> secrets.put("flowkernel", "FK_TEST", value))
                .isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(() -> secrets.put("demo", "PATH", value))
                .isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(() -> secrets.put("demo", "FK_TEST", value + "\n"))
                .isInstanceOf(ResponseStatusException.class);
        secrets.put("demo", "FK_TEST", value);
        assertThat(secrets.list().toString()).doesNotContain(value, "ciphertext", "nonce");
        byte[] first = db.queryForObject("SELECT ciphertext FROM project_secret", byte[].class);
        assertThat(new String(first)).doesNotContain(value);
        secrets.put("demo", "FK_TEST", value);
        assertThat(db.queryForObject("SELECT ciphertext FROM project_secret", byte[].class))
                .isNotEqualTo(first);
        long id = builds.submit(builds.head(), null);
        db.update(
                "UPDATE ci_build SET source_id='demo',branch='main',module_dir='.',image='demo:1'"
                        + " WHERE run_id=?",
                id);
        var lease =
                pool.poll(dev.flowkernel.rpc.Node.newBuilder().setName("secret-test").build())
                        .getLease();
        var request =
                dev.flowkernel.rpc.SecretRequest.newBuilder()
                        .setLease(lease)
                        .addNames("FK_TEST")
                        .build();
        assertThat(secrets.resolve(request).getValuesOrThrow("FK_TEST")).isEqualTo(value);
        assertThatThrownBy(() -> new ProjectSecrets(db, storage, "ba".repeat(32)).resolve(request))
                .isInstanceOf(IllegalArgumentException.class);
        var wrong = request.toBuilder().setLease(lease.toBuilder().setWorker("wrong")).build();
        assertThatThrownBy(() -> secrets.resolve(wrong))
                .isInstanceOf(IllegalArgumentException.class);
        db.update("UPDATE project_secret SET name='FK_OTHER'");
        assertThatThrownBy(
                        () -> secrets.resolve(request.toBuilder().setNames(0, "FK_OTHER").build()))
                .isInstanceOf(IllegalArgumentException.class);
        db.update("UPDATE project_secret SET name='FK_TEST'");
        db.update("UPDATE job_run SET lease_until=now()-interval '1 second' WHERE id=?", id);
        assertThatThrownBy(() -> secrets.resolve(request))
                .isInstanceOf(IllegalArgumentException.class);
        secrets.remove("demo", "FK_TEST");
        assertThat(secrets.list()).isEmpty();
    }
}
