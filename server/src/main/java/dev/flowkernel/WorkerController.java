package dev.flowkernel;

import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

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

    @PostMapping("/api/admin/workers/{name}/{action:drain|resume}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void maintenance(@PathVariable String name, @PathVariable String action) {
        if (!pool.setDraining(name, "drain".equals(action)))
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
    }

    @GetMapping("/api/workers")
    List<Map<String, Object>> nodes(Authentication auth) {
        return pool.nodes(projects.scope(auth));
    }
}
