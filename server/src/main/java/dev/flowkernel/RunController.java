package dev.flowkernel;

import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/runs")
class RunController {
    private final RunQueue queue;
    RunController(RunQueue queue) { this.queue = queue; }

    @PostMapping
    @ResponseStatus(HttpStatus.ACCEPTED)
    Map<String,Long> submit(@RequestParam String job) {
        long id = queue.submit(job).orElseThrow(() -> new ResponseStatusException(HttpStatus.BAD_REQUEST));
        return Map.of("id", id);
    }

    @GetMapping
    List<Map<String,Object>> recent() { return queue.recent(); }

    @GetMapping("/{id}")
    Map<String,Object> detail(@PathVariable long id) {
        return queue.find(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
    }

    @PostMapping("/{id}/cancel")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void cancel(@PathVariable long id) {
        if (!queue.cancel(id)) throw new ResponseStatusException(HttpStatus.CONFLICT);
    }
}
