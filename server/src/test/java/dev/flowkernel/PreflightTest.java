package dev.flowkernel;

import static org.assertj.core.api.Assertions.*;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.web.server.ResponseStatusException;

import java.nio.file.*;
import java.util.*;

class PreflightTest {
    @TempDir Path root;

    private String git(String... args) throws Exception {
        List<String> cmd =
                new ArrayList<>(
                        List.of(
                                "git",
                                "-c",
                                "user.name=Fixture",
                                "-c",
                                "user.email=fixture@example.invalid",
                                "-c",
                                "commit.gpgsign=false"));
        Collections.addAll(cmd, args);
        Process process =
                new ProcessBuilder(cmd).directory(root.toFile()).redirectErrorStream(true).start();
        String output = new String(process.getInputStream().readAllBytes()).strip();
        assertThat(process.waitFor()).as(output).isZero();
        return output;
    }

    private String revision() throws Exception {
        git("add", "app");
        git("commit", "-qm", "fixture");
        return git("rev-parse", "HEAD");
    }

    @Test
    void checksOnlyTheSelectedCommitWithoutPinning() throws Exception {
        git("init", "-q", "-b", "main");
        Path module = Files.createDirectory(root.resolve("app"));
        Files.writeString(module.resolve("readme"), "test");
        String first = revision();
        GitSources sources = new GitSources(root, root.resolve("storage"), "");
        for (String id : List.of("docker", "go", "missing")) {
            sources.add(
                    new GitSources.Entry(
                            id,
                            root.toString(),
                            "main",
                            id.equals("missing") ? "absent" : "app",
                            id.equals("go") ? "" : "python:3.13-slim"),
                    Map::of);
        }
        assertThat(sources.preflight("missing", first)).isEqualTo("MODULE_MISSING");
        assertThat(sources.preflight("docker", first)).isEqualTo("WORKFLOW_MISSING");
        assertThat(sources.preflight("go", first)).isEqualTo("GO_MODULE_MISSING");
        Path workflow = module.resolve(".flowkernel.yml");
        Files.writeString(workflow, "");
        assertThat(sources.preflight("docker", revision())).isEqualTo("WORKFLOW_SIZE");
        assertThatThrownBy(() -> sources.preflight("docker", first))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("409");
        Files.writeString(workflow, "x".repeat(16385));
        assertThat(sources.preflight("docker", revision())).isEqualTo("WORKFLOW_SIZE");
        Files.writeString(workflow, "x".repeat(16384));
        String latest = revision();
        assertThat(sources.preflight("docker", latest)).isEqualTo("FOUND");
        assertThat(sources.preflight("go", latest)).isEqualTo("IMAGE_REQUIRED");
        assertThat(
                        git(
                                "-C",
                                "storage/.git-cache/repo-docker.git",
                                "for-each-ref",
                                "refs/flowkernel"))
                .isEmpty();
        Files.delete(workflow);
        Files.createDirectory(workflow);
        Files.writeString(workflow.resolve("entry"), "test");
        assertThat(sources.preflight("docker", revision())).isEqualTo("NOT_REGULAR");
    }
}
