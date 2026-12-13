package dev.flowkernel;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
@ConditionalOnProperty(name = "flowkernel.dispatch", matchIfMissing = true)
class SchedulePoller {
    private final Schedules schedules;

    private final Pipelines pipelines;

    SchedulePoller(Schedules schedules, Pipelines pipelines) {
        this.schedules = schedules;
        this.pipelines = pipelines;
    }

    @Scheduled(fixedDelay = 300)
    void advance() {
        pipelines.advance();
    }

    @Scheduled(fixedDelay = 500)
    void poll() {
        schedules.dispatchDue();
    }
}
