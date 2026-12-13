package dev.flowkernel;

import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/runs")
class RunController {
    private final RunQueue queue;
    private final ProjectAccess projects;

    RunController(RunQueue queue, ProjectAccess projects) {
        this.queue = queue;
        this.projects = projects;
    }

    @PostMapping
    @ResponseStatus(HttpStatus.ACCEPTED)
    Map<String, Long> submit(
            @RequestParam String job,
            @RequestParam(defaultValue = "1") int priority,
            @RequestParam(defaultValue = "0") int retries) {
        long id =
                queue.submit(job, priority, retries)
                        .orElseThrow(() -> new ResponseStatusException(HttpStatus.BAD_REQUEST));
        return Map.of("id", id);
    }

    @GetMapping
    List<Map<String, Object>> recent(Authentication auth) {
        return queue.recent(projects.scope(auth));
    }

    @GetMapping("/{id}")
    Map<String, Object> detail(Authentication auth, @PathVariable long id) {
        projects.requireRun(auth, id, false);
        return queue.find(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
    }

    @PostMapping("/{id}/cancel")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void cancel(Authentication auth, @PathVariable long id) {
        projects.requireRun(auth, id, true);
        if (!queue.cancel(id)) throw new ResponseStatusException(HttpStatus.CONFLICT);
    }
}
