package dev.flowkernel;

import static org.assertj.core.api.Assertions.*;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;

class WorkerTlsTest {
    @TempDir Path dir;

    private RemoteWorkers registry(String option) throws Exception {
        var registry = dir.resolve("registry.json");
        Files.writeString(
                registry,
                """
                [{"name":"edge","platform":"linux/arm64","sources":["reports"],"tokenSha256":"%s"%s}]
                """
                        .formatted("a".repeat(64), option));
        return new RemoteWorkers(registry.toString());
    }

    @Test
    void explicitTransportPolicy() throws Exception {
        var legacy = registry("");
        assertThat(WorkerTls.load("", legacy)).isNull();
        assertThat(legacy.requiresTls("edge")).isFalse();
        assertThatThrownBy(() -> WorkerTls.load(dir.toString(), legacy))
                .isInstanceOf(IllegalArgumentException.class);
        for (var option :
                java.util.List.of(
                        ",\"requireTls\":null",
                        ",\"requireTls\":1",
                        ",\"requireTLS\":true",
                        ",\"requireTls\":true,\"requireTls\":false")) {
            assertThatThrownBy(() -> registry(option)).isInstanceOf(IllegalArgumentException.class);
        }
    }

    @Test
    void missingListenerOrKeysCannotEnablePlaintext() throws Exception {
        var direct = registry(",\"requireTls\":true");
        assertThat(direct.requiresTls("edge")).isTrue();
        assertThatThrownBy(() -> WorkerTls.load("", direct))
                .isInstanceOf(IllegalArgumentException.class);
        for (String bind :
                java.util.List.of(
                        "0.0.0.0 9443",
                        ":: 9443",
                        "localhost 9443",
                        "127.0.0.1 0",
                        "127.0.0.1 9443")) {
            Files.writeString(dir.resolve("listen"), bind);
            assertThatThrownBy(() -> WorkerTls.load(dir.toString(), direct))
                    .isInstanceOf(IllegalArgumentException.class);
        }
    }
}
