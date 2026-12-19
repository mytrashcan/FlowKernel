package dev.flowkernel;

import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

import tools.jackson.databind.json.JsonMapper;

import java.util.*;
import java.util.function.Function;

/** Recognize files in a Git tree. Only built-in literals can become workflow commands. */
final class WorkflowDiscovery {
    record Draft(
            String module, String stack, String marker, String image, String yaml, String note) {}

    record Report(String revision, List<Draft> drafts, List<String> existing) {}

    private static final int MAX_PROJECTS = 24;
    private static final Set<String> MARKERS =
            Set.of(
                    "pom.xml",
                    "build.gradle",
                    "build.gradle.kts",
                    "package.json",
                    "go.mod",
                    "pyproject.toml",
                    "requirements.txt",
                    "Cargo.toml",
                    "CMakeLists.txt",
                    "main.c",
                    "main.cpp",
                    ".flowkernel.yml");
    private static final Set<String> SKIP =
            Set.of("node_modules", "vendor", "target", ".venv", "dist", "build", "__pycache__");

    static Report analyze(
            String revision, String scope, String listing, Function<String, String> readPackage) {
        var modules = new TreeMap<String, Map<String, String>>();
        for (String line : listing.split("\0")) {
            int tab = line.indexOf('\t');
            if (tab < 0) continue;
            String path = line.substring(tab + 1);
            int slash = path.lastIndexOf('/');
            String module = slash < 0 ? "." : path.substring(0, slash);
            String name = path.substring(slash + 1);
            if (!MARKERS.contains(name)) continue;
            if (!module.equals(".") && !GitSources.validPath(module)) continue;
            if (!scope.equals(".") && !module.equals(scope) && !module.startsWith(scope + "/"))
                continue;
            if (Arrays.stream(module.split("/")).anyMatch(SKIP::contains)) continue;
            if (!line.startsWith("100644 blob ")
                    && !line.startsWith("100755 blob ")
                    && !name.equals(".flowkernel.yml")) continue;
            modules.computeIfAbsent(module, k -> new HashMap<>())
                    .put(name, line.substring(line.lastIndexOf(' ', tab) + 1, tab));
            if (modules.size() > MAX_PROJECTS) throw tooLarge();
        }
        var drafts = new ArrayList<Draft>();
        var existing = new ArrayList<String>();
        modules.forEach(
                (module, files) -> {
                    if (files.containsKey(".flowkernel.yml")) existing.add(module);
                    else suggest(module, files, readPackage, drafts);
                });
        return new Report(revision, drafts, existing);
    }

    private static ResponseStatusException tooLarge() {
        return new ResponseStatusException(HttpStatus.valueOf(413));
    }

    private static void suggest(
            String module,
            Map<String, String> files,
            Function<String, String> readPackage,
            List<Draft> drafts) {
        for (String marker : new TreeSet<>(files.keySet())) {
            switch (marker) {
                case "pom.xml" ->
                        drafts.add(
                                draft(
                                        module,
                                        "Maven",
                                        marker,
                                        "maven:3.9-eclipse-temurin-21",
                                        "Use the project JDK and seed the offline Maven repository"
                                                + " in the image.",
                                        "mvn -B -o verify"));
                case "build.gradle", "build.gradle.kts" -> {
                    if (marker.equals("build.gradle.kts") && files.containsKey("build.gradle"))
                        continue;
                    drafts.add(
                            draft(
                                    module,
                                    "Gradle",
                                    marker,
                                    "gradle:8-jdk21",
                                    "Match the project Gradle and JDK versions. Preload plugins and"
                                            + " dependencies.",
                                    "gradle --offline --no-daemon build"));
                }
                case "go.mod" ->
                        drafts.add(
                                draft(
                                        module,
                                        "Go",
                                        marker,
                                        "golang:1.27.5-bookworm",
                                        "Vendor external modules or provide an offline module"
                                                + " cache.",
                                        "GOTOOLCHAIN=local GOPROXY=off go test ./...",
                                        "GOTOOLCHAIN=local GOPROXY=off go build ./..."));
                case "Cargo.toml" ->
                        drafts.add(
                                draft(
                                        module,
                                        "Rust",
                                        marker,
                                        "rust:1-bookworm",
                                        "Vendor crates or preload the Cargo registry.",
                                        "cargo test --offline",
                                        "cargo build --offline --release"));
                case "package.json" ->
                        drafts.add(node(module, readPackage.apply(files.get(marker))));
                case "requirements.txt", "pyproject.toml" -> {
                    if (marker.equals("requirements.txt") && files.containsKey("pyproject.toml"))
                        continue;

                    drafts.add(
                            draft(
                                    module,
                                    "Python",
                                    marker,
                                    "python:3.13-slim",
                                    "Preinstall dependencies. Confirm unittest discovers your tests"
                                            + " or change the runner.",
                                    "python -m unittest discover -v"));
                }
                case "CMakeLists.txt" ->
                        drafts.add(
                                draft(
                                        module,
                                        "CMake",
                                        marker,
                                        "gcc:14-bookworm",
                                        "Use a GCC-based image with CMake and CTest installed."
                                                + " Match its name in the YAML and registration.",
                                        "cmake -S . -B build",
                                        "cmake --build build",
                                        "ctest --test-dir build --output-on-failure"));
                case "main.c", "main.cpp" -> {
                    if (files.containsKey("CMakeLists.txt")) continue;
                    boolean cpp = marker.endsWith(".cpp");
                    drafts.add(
                            draft(
                                    module,
                                    cpp ? "C++" : "C",
                                    marker,
                                    "gcc:14-bookworm",
                                    "Single-file compilation. Add project-specific tests before"
                                            + " use.",
                                    cpp
                                            ? "g++ -std=c++20 main.cpp -o app"
                                            : "gcc -std=c17 main.c -o app"));
                }
            }
        }
    }

    private static Draft node(String module, String manifest) {
        var commands = new ArrayList<String>();
        String note =
                "Preload dependencies. Review npm scripts and lifecycle hooks before running.";
        try {
            var scripts = JsonMapper.shared().readTree(manifest).path("scripts");
            for (String key : List.of("test", "build")) {
                if (scripts.path(key).isString() && !scripts.path(key).asString().isBlank())
                    commands.add("npm run " + key);
            }
        } catch (RuntimeException invalid) {
            note = "Could not parse package.json. Check the manifest and test command.";
        }
        if (commands.isEmpty()) {
            commands.add("node --test");
            note += " Confirm the Node test runner discovers your tests.";
        }
        return draft(
                module,
                "Node.js",
                "package.json",
                "node:22-bookworm-slim",
                note,
                commands.toArray(String[]::new));
    }

    private static Draft draft(
            String module,
            String stack,
            String marker,
            String image,
            String note,
            String... commands) {
        var yaml = new StringBuilder("version: 1\nimage: ").append(image).append("\nsteps:\n");
        for (String command : commands) {
            yaml.append("  - name: ")
                    .append(command)
                    .append("\n    run: ")
                    .append(command)
                    .append("\n");
        }
        return new Draft(module, stack, marker, image, yaml.toString(), note);
    }
}
