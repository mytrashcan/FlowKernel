package dev.flowkernel;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.util.HashMap;
import java.util.Map;

/** Operator policy. Repository content and build requests cannot extend the deadline. */
@Component
final class BuildTimeouts {
    private final Map<String, Integer> overrides = new HashMap<>();

    BuildTimeouts(@Value("${FLOWKERNEL_BUILD_TIMEOUTS:}") String config) {
        if (config.isBlank()) return;
        for (String pair : config.split(",", -1)) {
            String[] parts = pair.strip().split("=", -1);
            if (parts.length != 2
                    || !parts[0].matches("[a-z][a-z0-9_-]{0,39}")
                    || !parts[1].matches("[1-9][0-9]{1,3}")) {
                throw new IllegalArgumentException(
                        "Expected FLOWKERNEL_BUILD_TIMEOUTS=project=seconds,...");
            }
            int seconds = Integer.parseInt(parts[1]);
            if (seconds < 30 || seconds > 1800 || overrides.putIfAbsent(parts[0], seconds) != null)
                throw new IllegalArgumentException(
                        "Use one timeout per project, between 30 and 1800 seconds");
        }
    }

    int seconds(String source) {
        return overrides.getOrDefault(source, 180);
    }
}
