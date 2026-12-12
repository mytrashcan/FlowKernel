package dev.flowkernel;

import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.*;

@RestController
class WorkerController {
    private final WorkerPool pool;
    WorkerController(WorkerPool pool) { this.pool = pool; }

    @GetMapping("/api/workers")
    List<Map<String,Object>> nodes() { return pool.nodes(); }
}
