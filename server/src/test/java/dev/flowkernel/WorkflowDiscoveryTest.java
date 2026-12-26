package dev.flowkernel;

import static org.assertj.core.api.Assertions.*;

import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.stream.Collectors;
import java.util.stream.IntStream;

class WorkflowDiscoveryTest {
    private String entry(String path) {
        return "100644 blob " + "a".repeat(40) + "\t" + path + "\0";
    }

    @Test
    void separatesStacksAndPreservesExistingFiles() {
        String tree =
                entry("pom.xml")
                        + entry("frontend/package.json")
                        + entry("frontend/go.mod")
                        + entry("nested/.flowkernel.yml")
                        + entry("nested/build.gradle")
                        + entry("vendor/helper/Cargo.toml")
                        + entry("node_modules/lib/package.json")
                        + entry("link/pom.xml").replace("100644", "120000")
                        + entry("unsafe dir/main.cpp");
        var report =
                WorkflowDiscovery.analyze(
                        "rev",
                        ".",
                        tree,
                        id -> "{\"scripts\":{\"test\":\"private-value\",\"build\":\"x\"}}");
        assertThat(report.existing()).containsExactly("nested");
        assertThat(report.drafts())
                .extracting(WorkflowDiscovery.Draft::stack)
                .containsExactly("Maven", "Go", "Node.js");
        assertThat(report.drafts().getLast().yaml())
                .contains("npm run test", "npm run build")
                .doesNotContain("private-value");
        assertThat(WorkflowDiscovery.analyze("rev", "frontend", tree, id -> "{}").drafts())
                .hasSize(2);
    }

    @Test
    void producesStandaloneWorkerCompatibleCommands() {
        var tree =
                entry("a/build.gradle.kts")
                        + entry("b/requirements.txt")
                        + entry("b/pyproject.toml")
                        + entry("c/CMakeLists.txt")
                        + entry("c/main.cpp")
                        + entry("d/Cargo.toml")
                        + entry("e/main.c")
                        + entry("f/main.cpp")
                        + entry("g/package.json");
        var report = WorkflowDiscovery.analyze("rev", ".", tree, id -> "bad json");
        assertThat(report.drafts())
                .extracting(WorkflowDiscovery.Draft::stack)
                .containsExactly("Gradle", "Python", "CMake", "Rust", "C", "C++", "Node.js");
        for (var draft : report.drafts()) {
            assertThat(draft.yaml())
                    .startsWith("version: 1\nimage: " + draft.image() + "\n")
                    .contains("\nsteps:\n")
                    .contains("    run: ");
            assertThat(draft.yaml().length()).isLessThan(16384);
        }
        assertThat(report.drafts().getLast().note()).contains("Could not parse");
    }

    @Test
    void selectsStandaloneOfflineProfiles() {
        var tree =
                entry("a/package.json")
                        + entry("a/package-lock.json")
                        + entry("b/requirements.txt")
                        + entry("c/pom.xml")
                        + entry("d/build.gradle")
                        + entry("e/go.mod")
                        + entry("f/pyproject.toml")
                        + entry("g/package.json");
        var drafts = WorkflowDiscovery.analyze("rev", ".", tree, id -> "{}").drafts();
        assertThat(drafts).hasSize(7);
        assertThat(drafts.get(1).yaml())
                .contains(
                        "  - name: 'Install offline wheels'",
                        "    run: 'python -m pip install --no-index --only-binary=:all: --target"
                                + " /tmp/work/.fk-python -r requirements.txt'");
        for (var draft : drafts) {
            var names = draft.yaml().lines().filter(line -> line.startsWith("  - name: ")).toList();
            for (String name : names)
                assertThat(name.substring(11, name.length() - 1).getBytes(StandardCharsets.UTF_8))
                        .hasSizeLessThanOrEqualTo(80);
        }
        assertThat(drafts.getFirst().inputs())
                .containsExactly("a/package.json", "a/package-lock.json");
        assertThat(drafts.getFirst().commands())
                .containsExactly("npm ci --offline --no-audit --no-fund", "node --test");
        assertThat(drafts.get(1).inputs()).containsExactly("b/requirements.txt");
        assertThat(drafts.get(1).cache()).isEqualTo("pip");
        for (int i = 0; i < 5; i++)
            assertThat(drafts.get(i).yaml())
                    .contains(
                            "cache: "
                                    + List.of("npm", "pip", "maven", "gradle", "go").get(i)
                                    + "\nsteps:");
        assertThat(drafts.get(1).yaml())
                .contains("--no-index --only-binary=:all:", "PYTHONPATH=/tmp/work/.fk-python");
        assertThat(drafts.get(5).yaml()).doesNotContain("cache:", "pip install");
        assertThat(drafts.get(6).yaml()).doesNotContain("cache:", "npm ci");
    }

    @Test
    void limitsAndUnknownProjects() {
        assertThat(WorkflowDiscovery.analyze("rev", ".", entry("README"), id -> "").drafts())
                .isEmpty();
        String listing =
                IntStream.range(0, 25)
                        .mapToObj(i -> entry("app" + i + "/go.mod"))
                        .collect(Collectors.joining());
        assertThatThrownBy(() -> WorkflowDiscovery.analyze("rev", ".", listing, id -> ""))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("413");
    }
}
