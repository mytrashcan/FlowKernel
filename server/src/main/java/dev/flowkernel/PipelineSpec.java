package dev.flowkernel;

import java.util.*;
import org.yaml.snakeyaml.LoaderOptions;
import org.yaml.snakeyaml.Yaml;
import org.yaml.snakeyaml.constructor.SafeConstructor;
import org.yaml.snakeyaml.error.YAMLException;

record PipelineSpec(String name, List<Step> steps) {
    record Step(String id, String job, List<String> needs, int priority, int retries) {}
    static class Invalid extends RuntimeException {
        Invalid(String message) { super(message); }
    }

    static PipelineSpec parse(String source, Set<String> jobs) {
        if (source.length()>16384 || source.indexOf(0)>=0) throw new Invalid("YAML은 16,384자 이내여야 합니다.");
        var options = new LoaderOptions();
        options.setAllowDuplicateKeys(false);
        options.setNestingDepthLimit(8);
        options.setMaxAliasesForCollections(0);
        Object document;
        try {
            document = new Yaml(new SafeConstructor(options)).load(source);
        } catch (YAMLException e) {
            throw new Invalid("YAML 문법과 중복 키를 확인하세요.");
        }
        if (!(document instanceof Map<?,?> spec) || !spec.keySet().equals(Set.of("name","steps"))
                || !(spec.get("name") instanceof String name) || name.isBlank() || name.length()>80
                || !(spec.get("steps") instanceof Map<?,?> raw) || raw.isEmpty() || raw.size()>32)
            throw new Invalid("name은 1~80자, steps는 1~32개로 입력하세요.");

        var pending = new LinkedHashMap<String,Step>();
        for (var entry : raw.entrySet()) {
            if (!(entry.getKey() instanceof String id) || !id.matches("[a-zA-Z][a-zA-Z0-9_-]{0,39}"))
                throw new Invalid("단계 ID는 영문자로 시작하는 40자 이내의 영문, 숫자, _, - 조합이어야 합니다.");
            if (!(entry.getValue() instanceof Map<?,?> step)
                    || !Set.of("job","needs","priority","retries").containsAll(step.keySet())
                    || !(step.get("job") instanceof String job) || !jobs.contains(job))
                throw new Invalid(id+" 단계의 작업명과 설정 키를 확인하세요.");
            var needs = new ArrayList<String>();
            if (step.containsKey("needs")) {
                if (!(step.get("needs") instanceof List<?> parents)) throw new Invalid(id+" 단계의 needs는 목록이어야 합니다.");
                for (Object parent : parents) {
                    if (!(parent instanceof String s) || !raw.containsKey(s) || needs.contains(s))
                        throw new Invalid(id+" 단계의 선행 작업이 누락되거나 중복됐습니다.");
                    needs.add(s);
                }
            }
            pending.put(id,new Step(id,job,needs,number(step,"priority",1,2),number(step,"retries",0,3)));
        }
        var ordered = new ArrayList<Step>();
        while (!pending.isEmpty()) {
            var ready = pending.values().stream()
                .filter(step -> Collections.disjoint(step.needs(),pending.keySet())).toList();
            if (ready.isEmpty()) throw new Invalid("순환 의존성이 있습니다. "+String.join(", ",pending.keySet()));
            for (var step : ready) {
                pending.remove(step.id());
                ordered.add(step);
            }
        }
        return new PipelineSpec(name.strip(),ordered);
    }

    private static int number(Map<?,?> step,String key,int fallback,int max) {
        if (!step.containsKey(key)) return fallback;
        if (step.get(key) instanceof Integer n && n>=0 && n<=max) return n;
        throw new Invalid(key+" 값은 0~"+max+" 사이의 정수여야 합니다.");
    }
}
