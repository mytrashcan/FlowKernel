package dev.flowkernel;

import org.yaml.snakeyaml.LoaderOptions;
import org.yaml.snakeyaml.Yaml;
import org.yaml.snakeyaml.constructor.SafeConstructor;
import org.yaml.snakeyaml.error.YAMLException;

import java.util.*;

record PipelineSpec(String name, List<Step> steps) {
    record Step(String id, String job, List<String> needs, int priority, int retries) {}

    static class Invalid extends RuntimeException {
        Invalid(String message) {
            super(message);
        }
    }

    static PipelineSpec parse(String source, Set<String> jobs) {
        if (source.length() > 16384 || source.indexOf(0) >= 0)
            throw new Invalid("YAML cannot exceed 16,384 characters.");
        var options = new LoaderOptions();
        options.setAllowDuplicateKeys(false);
        options.setNestingDepthLimit(8);
        options.setMaxAliasesForCollections(0);
        Object document;
        try {
            document = new Yaml(new SafeConstructor(options)).load(source);
        } catch (YAMLException e) {
            throw new Invalid("Check YAML syntax and duplicate keys.");
        }
        if (!(document instanceof Map<?, ?> spec)
                || !spec.keySet().equals(Set.of("name", "steps"))
                || !(spec.get("name") instanceof String name)
                || name.isBlank()
                || name.length() > 80
                || !(spec.get("steps") instanceof Map<?, ?> raw)
                || raw.isEmpty()
                || raw.size() > 32)
            throw new Invalid("Use a name of 1–80 characters and 1–32 steps.");

        var pending = new LinkedHashMap<String, Step>();
        for (var entry : raw.entrySet()) {
            if (!(entry.getKey() instanceof String id)
                    || !id.matches("[a-zA-Z][a-zA-Z0-9_-]{0,39}"))
                throw new Invalid(
                        "Step IDs must start with a letter and use at most 40 letters, digits,"
                                + " underscores or hyphens.");
            if (!(entry.getValue() instanceof Map<?, ?> step)
                    || !Set.of("job", "needs", "priority", "retries").containsAll(step.keySet())
                    || !(step.get("job") instanceof String job)
                    || !jobs.contains(job))
                throw new Invalid(id + " Check the job name and step keys.");
            var needs = new ArrayList<String>();
            if (step.containsKey("needs")) {
                if (!(step.get("needs") instanceof List<?> parents))
                    throw new Invalid(id + " Step dependencies must be a list.");
                for (Object parent : parents) {
                    if (!(parent instanceof String s) || !raw.containsKey(s) || needs.contains(s))
                        throw new Invalid(id + " Missing or duplicate dependency.");
                    needs.add(s);
                }
            }
            pending.put(
                    id,
                    new Step(
                            id,
                            job,
                            needs,
                            number(step, "priority", 1, 2),
                            number(step, "retries", 0, 3)));
        }
        var ordered = new ArrayList<Step>();
        while (!pending.isEmpty()) {
            var ready =
                    pending.values().stream()
                            .filter(step -> Collections.disjoint(step.needs(), pending.keySet()))
                            .toList();
            if (ready.isEmpty())
                throw new Invalid(
                        "Circular dependency detected. " + String.join(", ", pending.keySet()));
            for (var step : ready) {
                pending.remove(step.id());
                ordered.add(step);
            }
        }
        return new PipelineSpec(name.strip(), ordered);
    }

    private static int number(Map<?, ?> step, String key, int fallback, int max) {
        if (!step.containsKey(key)) return fallback;
        if (step.get(key) instanceof Integer n && n >= 0 && n <= max) return n;
        throw new Invalid(key + " must be an integer from 0 to " + max + ".");
    }
}
