package dev.flowkernel;

import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;

@RestController
class WorkerController {
    private final WorkerPool pool;
    private final ProjectAccess projects;

    WorkerController(WorkerPool pool, ProjectAccess projects) {
        this.pool = pool;
        this.projects = projects;
    }

    @GetMapping("/api/workers")
    List<Map<String, Object>> nodes(Authentication auth) {
        return pool.nodes(projects.scope(auth));
    }
}
