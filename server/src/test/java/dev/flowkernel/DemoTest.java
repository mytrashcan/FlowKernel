package dev.flowkernel;

import java.net.URI;
import java.net.http.*;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.beans.factory.annotation.Value;
import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class DemoTest {
    @Value("${local.server.port}") int port;

    private HttpResponse<String> post(String scenario) throws Exception {
        var uri = URI.create("http://127.0.0.1:" + port + "/api/demo/" + scenario);
        var request = HttpRequest.newBuilder(uri).POST(HttpRequest.BodyPublishers.noBody()).build();
        try (var client = HttpClient.newHttpClient()) {
            return client.send(request, HttpResponse.BodyHandlers.ofString());
        }
    }

    @Test void timeoutReleasesSlot() throws Exception {
        assertThat(post("slow").body()).contains("TIMED_OUT");
        assertThat(post("success").body()).contains("SUCCEEDED", "Processed 3 records");
    }

    @Test void failureCapturesLog() throws Exception {
        assertThat(post("failure").body()).contains("FAILED", "Record 2 has no identifier");
    }

    @Test void unknownScenarioIsRejected() throws Exception {
        assertThat(post("unknown").statusCode()).isEqualTo(400);
    }
}
