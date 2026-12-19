package dev.flowkernel;

import tools.jackson.databind.json.JsonMapper;

import java.util.*;
import java.util.regex.Pattern;

/** Suggest only known toolchain families. Never copy a repository script or tag into YAML. */
final class RuntimeHints {
    private static final Pattern GO =
            Pattern.compile("(?m)^\\s*go\\s+1\\.(\\d+)(?:\\.\\d+)?\\s*(?://.*)?$");
    private static final Pattern TOOLCHAIN =
            Pattern.compile("(?m)^\\s*toolchain\\s+go1\\.(\\d+)(?:\\.\\d+)?\\s*(?://.*)?$");
    private static final Pattern NODE = Pattern.compile("v?(20|22|24|26)(?:\\.(?:\\d+|x)){0,2}");
    private static final Pattern PYTHON = Pattern.compile("3\\.(10|11|12|13|14)(?:\\.\\d+)?");

    static String goImage(String module) {
        var version = GO.matcher(module);
        var toolchain = TOOLCHAIN.matcher(module);
        if (!version.find()) return "golang:1.27.5-bookworm";
        String minor = version.group(1);
        if (toolchain.find()
                && toolchain.group(1).matches("2[3-7]")
                && minor.matches("2[3-7]")
                && toolchain.group(1).compareTo(minor) > 0) minor = toolchain.group(1);
        return minor.matches("2[3-6]")
                ? "golang:1." + minor + "-bookworm"
                : "golang:1.27.5-bookworm";
    }

    static String javaMajor(String pin) {
        var major = pin.strip().split("\\.", 2)[0];
        return Set.of("11", "17", "21").contains(major) ? major : "21";
    }

    static String pythonImage(String pin) {
        var version = PYTHON.matcher(pin.strip());
        return version.matches() ? "python:3." + version.group(1) + "-slim" : "python:3.13-slim";
    }

    record Node(String image, String note, List<String> commands) {}

    static Node node(String manifest, String pin, Set<String> locks, boolean inherited) {
        var commands = new ArrayList<String>();
        String note = "";
        String manager = "";
        String runtime = pin.strip();
        try {
            var root = JsonMapper.shared().readTree(manifest);
            if (!root.isObject()) throw new IllegalArgumentException();
            if (runtime.isBlank()) runtime = root.path("engines").path("node").asString("").strip();
            var declared = root.path("packageManager").asString("");
            if (declared.matches("(npm|pnpm|yarn)@[0-9][0-9a-zA-Z.+-]*"))
                manager = declared.split("@")[0];
            else if (!declared.isBlank())
                note += "Unrecognized package manager. Review the commands. ";
            if (manager.isEmpty() && locks.size() == 1) manager = locks.iterator().next();
            if (locks.size() > 1 || (!locks.isEmpty() && !locks.contains(manager)))
                note += "Conflicting package manager hints. Resolve before running. ";
            if (manager.isEmpty()) manager = "npm";
            note += "Using " + manager + ". ";
            if (inherited)
                note +=
                        "Parent workspace detected. Only the selected directory is checked out."
                                + " Review workspace dependencies. ";
            if (!inherited && locks.equals(Set.of("npm")) && manager.equals("npm"))
                commands.add("npm ci --offline --no-audit --no-fund");
            if (!inherited && locks.equals(Set.of("pnpm")) && manager.equals("pnpm"))
                commands.add("pnpm install --offline --frozen-lockfile");
            var scripts = root.path("scripts");
            for (String key : List.of("test", "build")) {
                if (scripts.path(key).isString() && !scripts.path(key).asString().isBlank())
                    commands.add(manager + " run " + key);
            }
        } catch (RuntimeException invalid) {
            note = "Could not parse package.json. Check the manifest and test command. ";
        }
        var version = NODE.matcher(runtime);
        String major = "22";
        if (version.matches()) major = version.group(1);
        else if (!runtime.isEmpty())
            note += "Unsupported Node range or alias. Verify the default image. ";
        if (commands.stream().noneMatch(c -> c.contains(" run "))) {
            commands.add("node --test");
            note += "Confirm test discovery. ";
        }
        return new Node(
                "node:" + major + "-bookworm-slim",
                note
                        + "Preload the package manager and offline dependencies. Review lifecycle"
                        + " hooks.",
                commands);
    }
}
