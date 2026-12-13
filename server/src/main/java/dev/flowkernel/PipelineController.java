package dev.flowkernel;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.*;

@RestController
@RequestMapping("/api/pipelines")
class PipelineController {
    private final Pipelines pipelines;

    PipelineController(Pipelines pipelines) {
        this.pipelines = pipelines;
    }

    @GetMapping
    List<Map<String, Object>> list() {
        return pipelines.recent();
    }

    @GetMapping("/{id}")
    Map<String, Object> detail(@PathVariable long id) {
        return pipelines
                .find(id)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
    }

    @PostMapping(value = "/validate", consumes = "text/plain")
    PipelineSpec preview(@RequestBody String yaml) {
        return pipelines.validate(yaml);
    }

    @PostMapping(consumes = "text/plain")
    @ResponseStatus(HttpStatus.ACCEPTED)
    Map<String, Long> launch(@RequestBody String yaml) {
        return Map.of("id", pipelines.launch(yaml));
    }

    @ExceptionHandler(PipelineSpec.Invalid.class)
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    Map<String, String> invalid(PipelineSpec.Invalid error) {
        return Map.of("message", error.getMessage());
    }
}
