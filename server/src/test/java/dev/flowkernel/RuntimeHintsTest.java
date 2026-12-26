package dev.flowkernel;

import static org.assertj.core.api.Assertions.*;

import org.junit.jupiter.api.Test;

import java.util.Set;

class RuntimeHintsTest {
    @Test
    void runtimePinsAreConstrained() {
        assertThat(RuntimeHints.goImage("module example\ngo 1.24.1\ntoolchain go1.25.2\n"))
                .isEqualTo("golang:1.25-bookworm");
        assertThat(RuntimeHints.javaMajor("17.0.4")).isEqualTo("17");
        assertThat(RuntimeHints.pythonImage("3.12.5\n")).isEqualTo("python:3.12-slim");
        assertThat(RuntimeHints.pythonImage("3.12\nrun: leak")).isEqualTo("python:3.13-slim");
        var plan =
                RuntimeHints.node(
                        "{\"engines\":{\"node\":\"24.x\"},\"scripts\":{\"test\":\"leak\"}}",
                        "",
                        Set.of("npm"),
                        false);
        assertThat(plan.image()).isEqualTo("node:24-bookworm-slim");
        assertThat(plan.commands())
                .containsExactly("npm ci --offline --no-audit --no-fund", "npm run test");
        var conflict =
                RuntimeHints.node(
                        "{\"packageManager\":\"yarn@4.2.0\",\"scripts\":{\"test\":\"x\"}}",
                        "24\nrun: leak",
                        Set.of("npm"),
                        false);
        assertThat(conflict.image()).isEqualTo("node:22-bookworm-slim");
        assertThat(conflict.note()).contains("Conflicting", "Unsupported");
        assertThat(conflict.commands()).containsExactly("yarn run test");
    }

    private String entry(String path, String id) {
        return "100644 blob " + id + "\t" + path + "\0";
    }

    @Test
    void workspaceHintsRespectModuleBoundaries() {
        String tree =
                entry(".nvmrc", "root")
                        + entry("pnpm-lock.yaml", "lock")
                        + entry("packages/app/package.json", "package")
                        + entry("services/api/package.json", "package")
                        + entry("services/api/.node-version", "local")
                        + entry("services/api/pnpm-lock.yaml", "lock");
        var report =
                WorkflowDiscovery.analyze(
                        "rev",
                        ".",
                        tree,
                        id ->
                                switch (id) {
                                    case "root" -> "v24";
                                    case "local" -> "20.12.1";
                                    case "package" -> "{\"scripts\":{\"build\":\"private\"}}";
                                    default -> throw new AssertionError("Unexpected blob read");
                                });
        assertThat(report.drafts()).hasSize(2);
        var nested = report.drafts().getFirst();
        assertThat(nested.inputs())
                .containsExactly("packages/app/package.json", ".nvmrc", "pnpm-lock.yaml");
        assertThat(nested.note()).contains("Parent workspace");
        assertThat(nested.yaml())
                .contains("node:24-bookworm-slim", "pnpm run build")
                .doesNotContain("install", "private");
        var local = report.drafts().getLast();
        assertThat(local.inputs())
                .containsExactly(
                        "services/api/package.json",
                        "services/api/.node-version",
                        "services/api/pnpm-lock.yaml");
        assertThat(local.yaml())
                .contains("node:20-bookworm-slim", "pnpm install --offline --frozen-lockfile");
    }
}
