package dev.flowkernel;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.security.Principal;

@RestController
@RequestMapping("/api/admin/retention")
class RetentionController {
    record Confirmation(BuildRetention.Policy policy, String token) {}

    record Run(String token) {}

    private final BuildRetention retention;
    private final Builds builds;
    private final boolean dispatch;

    RetentionController(
            BuildRetention retention,
            Builds builds,
            @Value("${flowkernel.dispatch:true}") boolean dispatch) {
        this.retention = retention;
        this.builds = builds;
        this.dispatch = dispatch;
    }

    @GetMapping("/{source}")
    BuildRetention.Policy policy(@PathVariable String source) {
        return retention.policy(source);
    }

    @PostMapping("/{source}/preview")
    BuildRetention.Plan preview(
            @PathVariable String source, @RequestBody BuildRetention.Policy policy) {
        return retention.preview(source, policy);
    }

    @PostMapping("/{source}/save")
    BuildRetention.Policy save(
            @PathVariable String source,
            @RequestBody Confirmation input,
            jakarta.servlet.http.HttpServletRequest request) {
        if (input.policy() == null) throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        var policy = retention.save(source, input.policy(), input.token());
        request.setAttribute("audit.target", policy.toString());
        return policy;
    }

    @PostMapping("/{source}/run")
    BuildRetention.Result run(
            @PathVariable String source, @RequestBody Run input, Principal actor) {
        return retention.run(source, input.token(), actor.getName());
    }

    @Scheduled(initialDelay = 60000, fixedDelay = 3600000)
    void sweep() {
        if (!dispatch) return;
        for (var source : builds.sources().list()) {
            try {
                retention.automatic(source.id());
            } catch (RuntimeException error) {
                System.getLogger("retention")
                        .log(System.Logger.Level.ERROR, "Cleanup failed for " + source.id(), error);
            }
        }
    }
}
