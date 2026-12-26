package dev.flowkernel;

import static org.assertj.core.api.Assertions.*;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.HexFormat;

class DeploymentTargetsTest {
    @Test
    void keepsExistingApprovalsBoundAndSeparatesRemoteDestinations(@TempDir Path dir)
            throws Exception {
        Path file = dir.resolve("release");
        URI health = URI.create("http://localhost/health");
        var original = new DeploymentTargets.Target("web", "staging", file, health, null);
        String legacy = "web\0staging\0" + file + "\0" + health;
        assertThat(original.hash())
                .isEqualTo(
                        HexFormat.of()
                                .formatHex(
                                        MessageDigest.getInstance("SHA-256")
                                                .digest(legacy.getBytes(StandardCharsets.UTF_8))));
        var a = new RemoteTarget("host", 22, "deploy", "/key", "/hosts", "web");
        var b = new RemoteTarget("other", 22, "deploy", "/key", "/hosts", "web");
        assertThat(new DeploymentTargets.Target("web", "staging", file, health, a).hash())
                .isNotEqualTo(original.hash())
                .isNotEqualTo(
                        new DeploymentTargets.Target("web", "staging", file, health, b).hash());
    }

    @Test
    void rejectsInvalidSshOptions() {
        assertThatIllegalArgumentException()
                .isThrownBy(
                        () ->
                                new RemoteTarget("-invalid", 22, "deploy", "/key", "/hosts", "web")
                                        .validate());
        assertThatIllegalArgumentException()
                .isThrownBy(
                        () ->
                                new RemoteTarget(
                                                "host", 22, "deploy", "/key", "/hosts", "web other")
                                        .validate());
    }
}
