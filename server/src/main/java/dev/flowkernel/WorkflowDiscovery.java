package dev.flowkernel;

import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

import java.util.*;
import java.util.function.Function;

/** Recognize files in a Git tree. Only built-in literals can become workflow commands. */
final class WorkflowDiscovery {
    record Draft(
            String module,
            String stack,
            String marker,
            String image,
            String yaml,
            String note,
            String cache,
            List<String> commands,
            List<String> inputs) {

        Draft explain(Map<String, Map<String, String>> hints) {
            var paths = new LinkedHashSet<String>();
            paths.add(path(module, marker));
            switch (stack) {
                case "Node.js" -> {
                    paths.addAll(
                            nearest(module, hints, ".nvmrc", ".node-version").stream()
                                    .limit(1)
                                    .toList());
                    paths.addAll(
                            nearest(
                                    module,
                                    hints,
                                    "package-lock.json",
                                    "npm-shrinkwrap.json",
                                    "pnpm-lock.yaml",
                                    "yarn.lock"));
                }
                case "Maven", "Gradle" -> paths.addAll(nearest(module, hints, ".java-version"));
                case "Python" -> {
                    paths.addAll(nearest(module, hints, ".python-version"));
                    if (cache.equals("pip")) paths.add(path(module, "requirements.txt"));
                }
                default -> {}
            }
            return new Draft(
                    module, stack, marker, image, yaml, note, cache, commands, List.copyOf(paths));
        }
    }

    private static String path(String module, String file) {
        return module.equals(".") ? file : module + "/" + file;
    }

    private static List<String> nearest(
            String module, Map<String, Map<String, String>> hints, String... names) {
        for (String dir = module; ; dir = parent(dir)) {
            var files = hints.getOrDefault(dir, Map.of());
            List<String> paths = new ArrayList<>();
            for (String name : names) if (files.containsKey(name)) paths.add(path(dir, name));
            if (!paths.isEmpty() || dir.equals(".")) return paths;
        }
    }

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
    private static final Set<String> HINTS =
            Set.of(
                    ".nvmrc",
                    ".node-version",
                    ".python-version",
                    ".java-version",
                    "package-lock.json",
                    "npm-shrinkwrap.json",
                    "yarn.lock",
                    "pnpm-lock.yaml");
    private static final Set<String> SKIP =
            Set.of("node_modules", "vendor", "target", ".venv", "dist", "build", "__pycache__");

    static Report analyze(
            String revision, String scope, String listing, Function<String, String> readBlob) {
        var hints = new HashMap<String, Map<String, String>>();
        var modules = new TreeMap<String, Map<String, String>>();
        for (String line : listing.split("\0")) {
            int tab = line.indexOf('\t');
            if (tab < 0) continue;
            String path = line.substring(tab + 1);
            int slash = path.lastIndexOf('/');
            String module = slash < 0 ? "." : path.substring(0, slash);
            String name = path.substring(slash + 1);
            if (!MARKERS.contains(name) && !HINTS.contains(name)) continue;
            if (!module.equals(".") && !GitSources.validPath(module)) continue;
            if (!scope.equals(".") && !module.equals(scope) && !module.startsWith(scope + "/"))
                continue;
            if (Arrays.stream(module.split("/")).anyMatch(SKIP::contains)) continue;
            if (!line.startsWith("100644 blob ")
                    && !line.startsWith("100755 blob ")
                    && !name.equals(".flowkernel.yml")) continue;
            (HINTS.contains(name) ? hints : modules)
                    .computeIfAbsent(module, k -> new HashMap<>())
                    .put(name, line.substring(line.lastIndexOf(' ', tab) + 1, tab));
            if (modules.size() > MAX_PROJECTS) throw tooLarge();
        }
        var drafts = new ArrayList<Draft>();
        var existing = new ArrayList<String>();
        modules.forEach(
                (module, files) -> {
                    if (files.containsKey(".flowkernel.yml")) existing.add(module);
                    else suggest(module, files, hints, readBlob, drafts);
                });
        return new Report(revision, drafts.stream().map(d -> d.explain(hints)).toList(), existing);
    }

    private static ResponseStatusException tooLarge() {
        return new ResponseStatusException(HttpStatus.valueOf(413));
    }

    private static void suggest(
            String module,
            Map<String, String> files,
            Map<String, Map<String, String>> hints,
            Function<String, String> readBlob,
            List<Draft> drafts) {
        for (String marker : new TreeSet<>(files.keySet())) {
            switch (marker) {
                case "pom.xml" ->
                        drafts.add(
                                draft(
                                        module,
                                        "Maven",
                                        marker,
                                        "maven:3.9-eclipse-temurin-"
                                                + RuntimeHints.javaMajor(
                                                        pin(
                                                                module,
                                                                hints,
                                                                readBlob,
                                                                ".java-version")),
                                        "Use the project JDK and prepare the offline Maven"
                                                + " repository on each worker.",
                                        "mvn -B -o verify"));
                case "build.gradle", "build.gradle.kts" -> {
                    if (marker.equals("build.gradle.kts") && files.containsKey("build.gradle"))
                        continue;
                    drafts.add(
                            draft(
                                    module,
                                    "Gradle",
                                    marker,
                                    "gradle:8-jdk"
                                            + RuntimeHints.javaMajor(
                                                    pin(module, hints, readBlob, ".java-version")),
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
                                        RuntimeHints.goImage(readBlob.apply(files.get(marker))),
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
                        drafts.add(
                                node(module, readBlob.apply(files.get(marker)), hints, readBlob));
                case "requirements.txt", "pyproject.toml" -> {
                    if (marker.equals("requirements.txt") && files.containsKey("pyproject.toml"))
                        continue;

                    boolean requirements = files.containsKey("requirements.txt");
                    drafts.add(
                            draft(
                                    module,
                                    "Python",
                                    marker,
                                    RuntimeHints.pythonImage(
                                            pin(module, hints, readBlob, ".python-version")),
                                    requirements
                                            ? "Prepare an offline wheel directory for"
                                                    + " requirements.txt. Confirm test discovery."
                                            : "Preinstall dependencies. Confirm unittest discovers"
                                                    + " your tests or change the runner.",
                                    requirements
                                            ? new String[] {
                                                "python -m pip install --no-index"
                                                    + " --only-binary=:all: --target"
                                                    + " /tmp/work/.fk-python -r requirements.txt",
                                                "PYTHONPATH=/tmp/work/.fk-python python -m unittest"
                                                        + " discover -v"
                                            }
                                            : new String[] {"python -m unittest discover -v"}));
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

    private static String parent(String module) {
        int slash = module.lastIndexOf('/');
        return slash < 0 ? "." : module.substring(0, slash);
    }

    private static String pin(
            String module,
            Map<String, Map<String, String>> hints,
            Function<String, String> read,
            String... names) {
        for (String dir = module; ; dir = parent(dir)) {
            var files = hints.getOrDefault(dir, Map.of());
            for (String name : names)
                if (files.containsKey(name)) return read.apply(files.get(name));
            if (dir.equals(".")) return "";
        }
    }

    private static Draft node(
            String module,
            String manifest,
            Map<String, Map<String, String>> hints,
            Function<String, String> read) {
        var managers = new HashSet<String>();
        String dir = module;
        for (; ; dir = parent(dir)) {
            var files = hints.getOrDefault(dir, Map.of());
            if (files.containsKey("package-lock.json") || files.containsKey("npm-shrinkwrap.json"))
                managers.add("npm");
            if (files.containsKey("yarn.lock")) managers.add("yarn");
            if (files.containsKey("pnpm-lock.yaml")) managers.add("pnpm");
            if (!managers.isEmpty() || dir.equals(".")) break;
        }
        var plan =
                RuntimeHints.node(
                        manifest,
                        pin(module, hints, read, ".nvmrc", ".node-version"),
                        managers,
                        !managers.isEmpty() && !module.equals(dir));
        return draft(
                module,
                "Node.js",
                "package.json",
                plan.image(),
                plan.note(),
                plan.commands().toArray(String[]::new));
    }

    private static Draft draft(
            String module,
            String stack,
            String marker,
            String image,
            String note,
            String... commands) {
        String cache =
                switch (stack) {
                    case "Go" -> "go";
                    case "Maven" -> "maven";
                    case "Gradle" -> "gradle";
                    case "Node.js" -> commands[0].startsWith("npm ci ") ? "npm" : "";
                    case "Python" -> commands[0].startsWith("python -m pip install ") ? "pip" : "";
                    default -> "";
                };
        var yaml = new StringBuilder("version: 1\nimage: ").append(image).append("\n");
        if (!cache.isEmpty()) yaml.append("cache: ").append(cache).append("\n");
        yaml.append("steps:\n");
        for (String command : commands) {
            // The worker caps names at 80 bytes even when the command is longer.
            String name =
                    command.startsWith("python -m pip install ")
                            ? "Install offline wheels"
                            : command;
            // Colons followed by whitespace (pip's :all: option) introduce
            // mappings in plain YAML scalars. Quote every literal uniformly.
            yaml.append("  - name: '")
                    .append(name.replace("'", "''"))
                    .append("'\n    run: '")
                    .append(command.replace("'", "''"))
                    .append("'\n");
        }
        return new Draft(
                module,
                stack,
                marker,
                image,
                yaml.toString(),
                note,
                cache,
                List.of(commands),
                List.of());
    }
}
