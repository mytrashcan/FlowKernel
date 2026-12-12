package dev.flowkernel;

import java.nio.file.*;
import java.security.*;
import java.util.*;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;
import static org.assertj.core.api.Assertions.*;

@SpringBootTest(properties={
    "flowkernel.dispatch=false",
    "spring.flyway.default-schema=flowkernel_test",
    "spring.datasource.hikari.schema=flowkernel_test"
})
class BuildTest {
    @Autowired Builds builds;
    @Autowired RunQueue queue;
    @Autowired Pipelines pipelines;
    @Autowired JdbcTemplate db;
    @org.junit.jupiter.api.io.TempDir Path temp;

    @BeforeEach void reset() {
        assertThat(db.queryForObject("SELECT current_schema()",String.class)).isEqualTo("flowkernel_test");
        db.update("DELETE FROM flowkernel_test.job_run");
    }

    @Test void pinnedRevisionAndDedicatedRoute() {
        assertThat(queue.submit("worker-ci")).isEmpty();
        assertThatThrownBy(()->pipelines.validate("name: demo\nsteps:\n  build: {job: worker-ci}"))
            .isInstanceOf(PipelineSpec.Invalid.class);
        assertThatThrownBy(()->builds.submit("0".repeat(40),null)).isInstanceOf(ResponseStatusException.class);
        assertThat(builds.recent()).isEmpty();
    }

    @Test void signedPushIsIdempotent() throws Exception {
        String key=UUID.randomUUID().toString();
        var controller=new BuildController(builds,key,"example/flowkernel");
        UUID delivery=UUID.randomUUID();
        byte[] data=("""
            {"repository":{"full_name":"example/flowkernel"},"ref":"refs/heads/main","after":"%s"}
            """.formatted(builds.head())).getBytes();
        Mac mac=Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key.getBytes(),"HmacSHA256"));
        String sig="sha256="+HexFormat.of().formatHex(mac.doFinal(data));
        assertThatThrownBy(()->controller.github("push",delivery,"wrong",data))
            .isInstanceOf(ResponseStatusException.class);
        var first=controller.github("push",delivery,sig,data);
        assertThat(controller.github("push",delivery,sig,data)).isEqualTo(first);
        assertThat(builds.recent()).hasSize(1);
    }

    @Test void corruptBuildIsNotDownloadable() throws Exception {
        long id=builds.submit(builds.head(),null);
        var storage=new Builds(db,".",temp.toString());
        Path path=Files.createDirectories(temp.resolve(""+id)).resolve(Builds.FILE);
        Files.writeString(path,"linux arm64");
        String sha=HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(path)));
        db.update("UPDATE ci_build SET sha256=?,artifact_size=? WHERE run_id=?",sha,Files.size(path),id);
        assertThatThrownBy(()->storage.artifact(id)).isInstanceOf(ResponseStatusException.class);
        db.update("UPDATE job_run SET status='SUCCEEDED' WHERE id=?",id);
        assertThat(storage.artifact(id)).isEqualTo(Files.readAllBytes(path));
        Files.writeString(path,"modified");
        assertThatThrownBy(()->storage.artifact(id)).isInstanceOf(ResponseStatusException.class);
    }
}
