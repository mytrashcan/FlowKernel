package dev.flowkernel;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
@ConditionalOnProperty(name="flowkernel.dispatch", matchIfMissing=true)
class SchedulePoller {
    private final Schedules schedules;

    SchedulePoller(Schedules schedules) { this.schedules = schedules; }

    @Scheduled(fixedDelay=500)
    void poll() { schedules.dispatchDue(); }
}
