package dev.flowkernel;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/schedules")
class ScheduleController {
    private final Schedules schedules;

    ScheduleController(Schedules schedules) {
        this.schedules = schedules;
    }

    @GetMapping
    List<Map<String, Object>> list() {
        return schedules.list();
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    Map<String, Long> create(
            @RequestParam String job,
            @RequestParam String cron,
            @RequestParam(defaultValue = "1") int priority,
            @RequestParam(defaultValue = "0") int retries) {
        return Map.of("id", schedules.create(job, cron, priority, retries));
    }

    @PostMapping("/{id}/{action}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void change(@PathVariable long id, @PathVariable String action) {
        schedules.change(id, action);
    }
}
