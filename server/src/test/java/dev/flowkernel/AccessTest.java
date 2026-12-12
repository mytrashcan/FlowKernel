package dev.flowkernel;

import java.net.*;
import java.net.http.*;
import java.util.UUID;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.*;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.json.JsonMapper;
import static org.assertj.core.api.Assertions.*;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT,properties={
    "flowkernel.dispatch=false",
    "FLOWKERNEL_METRICS_TOKEN=test-only-token-for-metrics-123456789",
    "spring.flyway.default-schema=flowkernel_test",
    "spring.datasource.hikari.schema=flowkernel_test"
})
class AccessTest {
    @Value("${local.server.port}") int port;
    @Autowired Accounts accounts;
    @Autowired JdbcTemplate db;
    final String password=UUID.randomUUID().toString();

    @BeforeEach void setup() {
        assertThat(db.queryForObject("select current_schema()",String.class)).isEqualTo("flowkernel_test");
        db.update("DELETE FROM flowkernel_test.operator_account");
        db.update("DELETE FROM flowkernel_test.audit_event");
        accounts.create(new Accounts.Account("admin",password,"ADMIN"));
        accounts.create(new Accounts.Account("reader",password,"VIEWER"));
        accounts.create(new Accounts.Account("operator",password,"OPERATOR"));
    }

    class Browser implements AutoCloseable {
        final HttpClient http=HttpClient.newBuilder().cookieHandler(new CookieManager(null,CookiePolicy.ACCEPT_ALL)).build();
        String token;

        HttpResponse<String> call(String path,String body) throws Exception {
            var request=HttpRequest.newBuilder(URI.create("http://127.0.0.1:"+port+"/api/"+path));
            if (body!=null) {
                request.POST(HttpRequest.BodyPublishers.ofString(body))
                    .header("Content-Type",path.equals("login")?"application/x-www-form-urlencoded":"application/json");
                if (token!=null) request.header("X-CSRF-TOKEN",token);
            }
            return http.send(request.build(),HttpResponse.BodyHandlers.ofString());
        }
        String refresh() throws Exception {
            var response=call("session",null);
            assertThat(response.statusCode()).isEqualTo(200);
            var session=JsonMapper.shared().readTree(response.body());
            token=session.get("csrf").asString();
            return session.get("username").asString();
        }
        void login(String name) throws Exception {
            refresh();
            assertThat(call("login","username="+name+"&password="+password).statusCode()).isEqualTo(204);
            assertThat(refresh()).isEqualTo(name);
        }
        public void close() { http.close(); }
    }

    @Test void loginAndSessionBoundary() throws Exception {
        try (var b=new Browser()) {
            assertThat(b.call("runs",null).statusCode()).isEqualTo(401);
            assertThat(b.call("login","username=admin&password="+password).statusCode()).isEqualTo(403);
            b.refresh();
            assertThat(b.call("login","username=admin&password=wrong").statusCode()).isEqualTo(401);
            b.login("operator");
            assertThat(b.call("admin/audit",null).statusCode()).isEqualTo(403);
            assertThat(b.call("runs?job=inventory","").statusCode()).isEqualTo(202);
            assertThat(b.call("logout","").statusCode()).isEqualTo(204);
            assertThat(b.call("runs",null).statusCode()).isEqualTo(401);
        }
    }

    @Test void rolesAndRevocation() throws Exception {
        try (var reader=new Browser();var admin=new Browser()) {
            reader.login("reader");
            assertThat(reader.call("runs",null).statusCode()).isEqualTo(200);
            for (String path:new String[]{"runs?job=inventory","builds","schedules","pipelines","admin/users"}) {
                assertThat(reader.call(path,"{}").statusCode()).as(path).isEqualTo(403);
            }
            admin.login("admin");
            String change="{\"role\":\"OPERATOR\",\"enabled\":true}";
            assertThat(admin.call("admin/users/admin",change).statusCode()).isEqualTo(409);
            assertThat(admin.call("admin/users/reader",change).statusCode()).isEqualTo(204);
            assertThat(reader.call("runs",null).statusCode()).isEqualTo(401);
            reader.login("reader");
            assertThat(reader.call("runs?job=success","").statusCode()).isEqualTo(202);
            assertThat(admin.call("admin/users/reader",change.replace("true","false")).statusCode()).isEqualTo(204);
            assertThat(reader.call("runs",null).statusCode()).isEqualTo(401);
            assertThat(admin.call("admin/users",null).body()).doesNotContain("password_hash",password);
            var audit=admin.call("admin/audit?actor=reader",null).body();
            assertThat(audit).contains("POST /api/runs","403","202").doesNotContain(password,"password=");
            assertThat(db.queryForObject("""
                SELECT count(*) FROM audit_event WHERE actor='reader' AND action='POST /api/runs'
                AND response_code=202 AND target IS NOT NULL
                """,Integer.class)).isOne();
        }
    }
    @Test void monitoringPermissions() throws Exception {
        try (var browser=new Browser()) {
            assertThat(browser.call("operations",null).statusCode()).isEqualTo(401);
            var url=URI.create("http://127.0.0.1:"+port+"/actuator/prometheus");
            var plain=HttpRequest.newBuilder(url).GET();
            assertThat(browser.http.send(plain.build(),HttpResponse.BodyHandlers.ofString()).statusCode()).isEqualTo(401);
            var token=plain.header("Authorization","Bearer test-only-token-for-metrics-123456789").build();
            var scrape=browser.http.send(token,HttpResponse.BodyHandlers.ofString());
            assertThat(scrape.statusCode()).isEqualTo(200);
            assertThat(scrape.body()).contains("flowkernel_queue_jobs","flowkernel_workers","jvm_memory_used_bytes");
            browser.login("reader");
            assertThat(browser.call("operations",null).statusCode()).isEqualTo(200);
            assertThat(browser.http.send(HttpRequest.newBuilder(url).build(),HttpResponse.BodyHandlers.ofString())
                .statusCode()).isEqualTo(403);
        }
    }
}
