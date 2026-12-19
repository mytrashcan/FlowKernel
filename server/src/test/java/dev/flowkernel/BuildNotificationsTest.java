package dev.flowkernel;

import static org.assertj.core.api.Assertions.*;

import com.sun.net.httpserver.HttpServer;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

import java.io.*;
import java.net.*;
import java.nio.file.*;
import java.util.concurrent.*;

@SpringBootTest(
        properties = {
            "flowkernel.dispatch=false",
            "spring.flyway.default-schema=flowkernel_test",
            "spring.datasource.hikari.schema=flowkernel_test"
        })
class BuildNotificationsTest {
    @Autowired JdbcTemplate db;
    @Autowired TransactionTemplate tx;
    @TempDir Path dir;

    @AfterEach
    void reset() {
        db.update("DELETE FROM notification_target");
        db.update("DELETE FROM job_run WHERE job='worker-ci'");
    }

    void finish(String source, String status) {
        long id =
                db.queryForObject(
                        "INSERT INTO job_run(job) VALUES ('worker-ci') RETURNING id", Long.class);
        db.update(
                "INSERT INTO ci_build(run_id,revision,source_id) VALUES (?,repeat('a',40),?)",
                id,
                source);
        db.update(
                "UPDATE job_run SET status=?,output='private-build-output',finished_at=now() WHERE"
                        + " id=?",
                status,
                id);
        db.update("UPDATE job_run SET status=status WHERE id=?", id);
    }

    @Test
    void isolatedQueueAndRestart() throws Exception {
        var received = new LinkedBlockingQueue<String>();
        var http = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        http.createContext(
                "/",
                request -> {
                    var path = request.getRequestURI().getPath();
                    received.add(path + " " + new String(request.getRequestBody().readAllBytes()));
                    request.sendResponseHeaders(path.equals("/retry") ? 503 : 204, -1);
                    request.close();
                });
        http.start();
        try {
            var file = dir.resolve("routes.json");
            String base = "http://127.0.0.1:" + http.getAddress().getPort();
            Files.writeString(
                    file,
                    """
                    [{"source":"one","channel":"slack","url":"%s/slack"},
                    {"source":"one","channel":"discord","url":"%s/retry","failuresOnly":true}]
                    """
                            .formatted(base, base));
            var q = new BuildNotifications(db, tx, file.toString());
            q.activate();
            finish("two", "FAILED");
            finish("one", "SUCCEEDED");
            finish("one", "FAILED");
            assertThat(db.queryForObject("SELECT count(*) FROM build_notification", Integer.class))
                    .isEqualTo(3);
            for (int i = 0; i < 3; i++) assertThat(q.deliverOne()).isTrue();
            assertThat(q.deliverOne()).isFalse();
            assertThat(received)
                    .hasSize(3)
                    .allMatch(
                            s ->
                                    s.contains("FlowKernel | one #")
                                            && !s.contains("private-build-output"));
            assertThat(received.stream().filter(s -> s.contains("\"text\"")).count()).isEqualTo(2);
            assertThat(
                            received.stream()
                                    .filter(s -> s.contains("\"content\"") && s.contains("FAILED"))
                                    .count())
                    .isOne();
            var restarted = new BuildNotifications(db, tx, file.toString());
            restarted.activate();
            for (int i = 0; i < 3; i++) {
                db.update("UPDATE build_notification SET due_at=now() WHERE state='PENDING'");
                assertThat(restarted.deliverOne()).isTrue();
            }
            assertThat(restarted.deliverOne()).isFalse();
            assertThat(
                            db.queryForObject(
                                    "SELECT attempts FROM build_notification WHERE state='FAILED'",
                                    Integer.class))
                    .isEqualTo(4);
            finish("one", "FAILED");
            new BuildNotifications(db, tx, "").activate();
            assertThat(
                            db.queryForObject(
                                    "SELECT count(*) FROM build_notification WHERE"
                                            + " state='DISABLED'",
                                    Integer.class))
                    .isEqualTo(2);
        } finally {
            http.stop(0);
        }
    }

    @Test
    void rejectsMisspelledDeliveryFilter() throws Exception {
        var file =
                Files.writeString(
                        dir.resolve("bad-filter.json"),
                        """
                        [{"source":"one","channel":"slack","url":"https://hooks.slack.com/test","failureOnly":true}]
                        """);
        assertThatThrownBy(() -> NotificationTarget.load(file.toString()))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void rejectsUnknownHostsWithoutLeakingUrls() throws Exception {
        var file =
                Files.writeString(
                        dir.resolve("bad.json"),
                        """
                        [{"source":"one","channel":"slack","url":"https://example.org/private-hook"}]
                        """);
        assertThatThrownBy(() -> NotificationTarget.load(file.toString()))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("Invalid build notification configuration")
                .hasNoCause();
    }

    @Test
    void sendsEmailOnlyToLocalFixture() throws Exception {
        try (var server = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
            server.setSoTimeout(5000);
            var inbox =
                    CompletableFuture.supplyAsync(
                            () -> {
                                try (var socket = server.accept()) {
                                    socket.setSoTimeout(5000);
                                    var in =
                                            new BufferedReader(
                                                    new InputStreamReader(socket.getInputStream()));
                                    var out = new PrintWriter(socket.getOutputStream(), true);
                                    out.print("220 fixture\r\n");
                                    out.flush();
                                    var data = false;
                                    var message = new StringBuilder();
                                    for (String line; (line = in.readLine()) != null; ) {
                                        if (data && !line.equals(".")) {
                                            message.append(line).append("\n");
                                            continue;
                                        }
                                        data = line.equals("DATA");
                                        out.print(
                                                data
                                                        ? "354 go\r\n"
                                                        : line.equals("QUIT")
                                                                ? "221 bye\r\n"
                                                                : "250 ok\r\n");
                                        out.flush();
                                        if (line.equals("QUIT")) break;
                                    }
                                    return message.toString();
                                } catch (IOException ex) {
                                    throw new UncheckedIOException(ex);
                                }
                            });
            var file =
                    Files.writeString(
                            dir.resolve("email.json"),
                            """
                            [{"source":"one","channel":"email","host":"127.0.0.1","port":%d,"from":"ci@example.org","to":"dev@example.org"}]
                            """
                                    .formatted(server.getLocalPort()));
            var route = NotificationTarget.load(file.toString()).values().iterator().next();
            assertThat(route.send("FlowKernel build failed")).isTrue();
            assertThat(inbox.get(6, TimeUnit.SECONDS))
                    .contains("Subject: FlowKernel build failed", "To: dev@example.org");
        }
    }
}
