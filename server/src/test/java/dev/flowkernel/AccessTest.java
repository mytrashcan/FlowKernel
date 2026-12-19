package dev.flowkernel;

import static org.assertj.core.api.Assertions.*;

import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.*;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;

import tools.jackson.databind.json.JsonMapper;

import java.net.*;
import java.net.http.*;
import java.util.UUID;

@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {
            "flowkernel.dispatch=false",
            "FLOWKERNEL_METRICS_TOKEN=test-only-token-for-metrics-123456789",
            "spring.flyway.default-schema=flowkernel_test",
            "spring.datasource.hikari.schema=flowkernel_test"
        })
class AccessTest {
    @Value("${local.server.port}")
    int port;

    @Autowired Accounts accounts;
    @Autowired JdbcTemplate db;
    final String password = UUID.randomUUID().toString();

    @BeforeEach
    void setup() {
        assertThat(db.queryForObject("select current_schema()", String.class))
                .isEqualTo("flowkernel_test");
        db.update("DELETE FROM flowkernel_test.operator_account");
        db.update("DELETE FROM flowkernel_test.audit_event");
        accounts.create(new Accounts.Account("admin", password, "ADMIN"));
        accounts.create(new Accounts.Account("reader", password, "VIEWER"));
        accounts.create(new Accounts.Account("operator", password, "OPERATOR"));
    }

    class Browser implements AutoCloseable {
        final HttpClient http =
                HttpClient.newBuilder()
                        .cookieHandler(new CookieManager(null, CookiePolicy.ACCEPT_ALL))
                        .build();
        String token;

        HttpResponse<String> call(String path, String body) throws Exception {
            var request =
                    HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/" + path));
            if (body != null) {
                request.POST(HttpRequest.BodyPublishers.ofString(body))
                        .header(
                                "Content-Type",
                                path.equals("login")
                                        ? "application/x-www-form-urlencoded"
                                        : "application/json");
                if (token != null) request.header("X-CSRF-TOKEN", token);
            }
            return http.send(request.build(), HttpResponse.BodyHandlers.ofString());
        }

        String refresh() throws Exception {
            var response = call("session", null);
            assertThat(response.statusCode()).isEqualTo(200);
            var session = JsonMapper.shared().readTree(response.body());
            assertThat(session.get("timezone").asString())
                    .isEqualTo(System.getenv().getOrDefault("FLOWKERNEL_TIMEZONE", "Asia/Seoul"));
            token = session.get("csrf").asString();
            return session.get("username").asString();
        }

        void login(String name) throws Exception {
            refresh();
            assertThat(call("login", "username=" + name + "&password=" + password).statusCode())
                    .isEqualTo(204);
            assertThat(refresh()).isEqualTo(name);
        }

        public void close() {
            http.close();
        }
    }

    @Test
    void loginAndSessionBoundary() throws Exception {
        try (var b = new Browser()) {
            assertThat(b.call("runs", null).statusCode()).isEqualTo(401);
            assertThat(b.call("login", "username=admin&password=" + password).statusCode())
                    .isEqualTo(403);
            b.refresh();
            assertThat(b.call("login", "username=admin&password=wrong").statusCode())
                    .isEqualTo(401);
            b.login("operator");
            assertThat(b.call("admin/audit", null).statusCode()).isEqualTo(403);
            assertThat(b.call("runs?job=inventory", "").statusCode()).isEqualTo(202);
            assertThat(b.call("logout", "").statusCode()).isEqualTo(204);
            assertThat(b.call("runs", null).statusCode()).isEqualTo(401);
        }
    }

    @Test
    void rolesAndRevocation() throws Exception {
        try (var reader = new Browser();
                var admin = new Browser()) {
            reader.login("reader");
            assertThat(reader.call("runs", null).statusCode()).isEqualTo(200);
            for (String path :
                    new String[] {
                        "runs?job=inventory", "builds", "schedules", "pipelines", "admin/users"
                    }) {
                assertThat(reader.call(path, "{}").statusCode()).as(path).isEqualTo(403);
            }
            admin.login("admin");
            String change = "{\"role\":\"OPERATOR\",\"enabled\":true}";
            assertThat(admin.call("admin/users/admin", change).statusCode()).isEqualTo(409);
            assertThat(admin.call("admin/users/reader", change).statusCode()).isEqualTo(204);
            assertThat(reader.call("runs", null).statusCode()).isEqualTo(401);
            reader.login("reader");
            assertThat(reader.call("runs?job=success", "").statusCode()).isEqualTo(202);
            assertThat(
                            admin.call("admin/users/reader", change.replace("true", "false"))
                                    .statusCode())
                    .isEqualTo(204);
            assertThat(reader.call("runs", null).statusCode()).isEqualTo(401);
            assertThat(admin.call("admin/users", null).body())
                    .doesNotContain("password_hash", password);
            var audit = admin.call("admin/audit?actor=reader", null).body();
            assertThat(audit)
                    .contains("POST /api/runs", "403", "202")
                    .doesNotContain(password, "password=");
            assertThat(
                            db.queryForObject(
                                    """
                                    SELECT count(*) FROM audit_event WHERE actor='reader' AND action='POST /api/runs'
                                    AND response_code=202 AND target IS NOT NULL
                                    """,
                                    Integer.class))
                    .isOne();
        }
    }

    @Test
    void monitoringPermissions() throws Exception {
        try (var browser = new Browser()) {
            assertThat(browser.call("operations", null).statusCode()).isEqualTo(401);
            var url = URI.create("http://127.0.0.1:" + port + "/actuator/prometheus");
            var plain = HttpRequest.newBuilder(url).GET();
            assertThat(
                            browser.http
                                    .send(plain.build(), HttpResponse.BodyHandlers.ofString())
                                    .statusCode())
                    .isEqualTo(401);
            var token =
                    plain.header("Authorization", "Bearer test-only-token-for-metrics-123456789")
                            .build();
            var scrape = browser.http.send(token, HttpResponse.BodyHandlers.ofString());
            assertThat(scrape.statusCode()).isEqualTo(200);
            assertThat(scrape.body())
                    .contains(
                            "flowkernel_queue_jobs", "flowkernel_workers", "jvm_memory_used_bytes");
            browser.login("reader");
            assertThat(browser.call("operations", null).statusCode()).isEqualTo(200);
            assertThat(
                            browser.http
                                    .send(
                                            HttpRequest.newBuilder(url).build(),
                                            HttpResponse.BodyHandlers.ofString())
                                    .statusCode())
                    .isEqualTo(403);
        }
    }

    @Autowired Builds builds;

    @Test
    void projectIsolationAndLiveRevocation() throws Exception {
        db.update("DELETE FROM flowkernel_test.job_run");
        String revision = builds.head();
        long id = builds.submit(revision, null);
        long hidden = builds.submit(revision, null);
        db.update("UPDATE ci_build SET source_id='internal' WHERE run_id=?", hidden);
        db.update("UPDATE job_run SET output='restricted-output' WHERE id=?", hidden);
        String path = "admin/projects/flowkernel/operator";
        String view = "{\"role\":\"VIEWER\"}",
                operate = "{\"role\":\"OPERATOR\"}",
                none = "{\"role\":\"NONE\"}";
        String submit = "{\"revision\":\"" + revision + "\"}";
        try (var user = new Browser();
                var admin = new Browser()) {
            user.login("operator");
            admin.login("admin");
            assertThat(user.call("builds/sources", null).body()).isEqualTo("[]");
            assertThat(user.call("builds", null).body()).isEqualTo("[]");
            assertThat(user.call("runs", null).body()).isEqualTo("[]");
            assertThat(user.call("builds", submit).statusCode()).isEqualTo(404);
            assertThat(user.call(path, operate).statusCode()).isEqualTo(403);
            assertThat(user.call("admin/projects", null).statusCode()).isEqualTo(403);
            assertThat(user.call("admin/retention/flowkernel", null).statusCode()).isEqualTo(403);
            for (String route : new String[] {"preview", "save", "run"})
                assertThat(user.call("admin/retention/flowkernel/" + route, "{}").statusCode())
                        .isEqualTo(403);
            assertThat(admin.call("admin/projects/flowkernel/reader", operate).statusCode())
                    .isEqualTo(409);
            assertThat(admin.call("admin/projects/missing/operator", view).statusCode())
                    .isEqualTo(404);
            assertThat(admin.call(path, view).statusCode()).isEqualTo(204);
            assertThat(user.call("runs", null).statusCode()).isEqualTo(401);
            user.login("operator");
            assertThat(user.call("builds/sources", null).body())
                    .contains("flowkernel", "\"writable\":false");
            assertThat(user.call("builds", null).body())
                    .contains(revision)
                    .doesNotContain("internal");
            assertThat(user.call("runs", null).body())
                    .contains("worker-ci", "\"project_writable\":false")
                    .doesNotContain("restricted-output");
            assertThat(user.call("builds", submit).statusCode()).isEqualTo(403);
            assertThat(user.call("runs/" + id + "/cancel", "").statusCode()).isEqualTo(403);
            for (String route :
                    new String[] {
                        "builds?source=internal",
                        "builds/source?source=internal",
                        "runs/" + hidden,
                        "builds/" + hidden + "/steps",
                        "builds/" + hidden + "/events",
                        "builds/" + hidden + "/artifact"
                    }) assertThat(user.call(route, null).statusCode()).as(route).isEqualTo(404);
            assertThat(user.call("runs/" + hidden + "/cancel", "").statusCode()).isEqualTo(404);
            assertThat(admin.call(path, operate).statusCode()).isEqualTo(204);
            assertThat(user.call("runs", null).statusCode()).isEqualTo(401);
            user.login("operator");
            assertThat(user.call("builds", submit).statusCode()).isEqualTo(202);
            assertThat(user.call("runs/" + id + "/cancel", "").statusCode()).isEqualTo(204);
            long queued = db.queryForObject("SELECT max(run_id) FROM ci_build", Long.class);
            var uri = URI.create("http://127.0.0.1:" + port + "/api/builds/" + queued + "/events");
            var stream =
                    user.http.send(
                            HttpRequest.newBuilder(uri)
                                    .timeout(java.time.Duration.ofSeconds(8))
                                    .build(),
                            HttpResponse.BodyHandlers.ofInputStream());
            assertThat(stream.statusCode()).isEqualTo(200);
            try (var in = stream.body()) {
                assertThat(in.read()).isEqualTo((int) ':');
                assertThat(admin.call(path, none).statusCode()).isEqualTo(204);
                var end =
                        java.util.concurrent.CompletableFuture.supplyAsync(
                                () -> {
                                    try {
                                        return new String(in.readAllBytes());
                                    } catch (java.io.IOException ex) {
                                        throw new java.io.UncheckedIOException(ex);
                                    }
                                });
                assertThat(end.get(5, java.util.concurrent.TimeUnit.SECONDS))
                        .doesNotContain("event:chunk");
            }
            assertThat(user.call("builds", null).statusCode()).isEqualTo(401);
            user.login("operator");
            assertThat(user.call("builds/sources", null).body()).isEqualTo("[]");
            assertThat(admin.call("admin/audit", null).body()).contains(path, "NONE", "OPERATOR");
        } finally {
            db.update("DELETE FROM flowkernel_test.job_run");
        }
    }

    @Test
    void accountDowngradeDoesNotRestoreOldProjectWriteAccess() throws Exception {
        try (var admin = new Browser();
                var user = new Browser()) {
            admin.login("admin");
            String path = "admin/projects/flowkernel/operator";
            String operate = "{\"role\":\"OPERATOR\"}";
            assertThat(admin.call(path, operate).statusCode()).isEqualTo(204);
            user.login("operator");
            assertThat(user.call("builds/sources", null).body()).contains("\"writable\":true");
            assertThat(admin.call(path, operate).statusCode()).isEqualTo(204);
            assertThat(user.call("runs", null).statusCode()).isEqualTo(200);
            for (String role : new String[] {"VIEWER", "OPERATOR"}) {
                assertThat(
                                admin.call(
                                                "admin/users/operator",
                                                "{\"role\":\"" + role + "\",\"enabled\":true}")
                                        .statusCode())
                        .isEqualTo(204);
            }
            assertThat(user.call("builds/sources", null).statusCode()).isEqualTo(401);
            user.login("operator");
            assertThat(user.call("builds/sources", null).body()).contains("\"writable\":false");
            assertThat(user.call("builds", "{}").statusCode()).isEqualTo(403);
        }
    }
}
