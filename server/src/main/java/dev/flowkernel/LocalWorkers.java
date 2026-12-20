package dev.flowkernel;

import jakarta.annotation.PreDestroy;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

@Component
@ConditionalOnProperty(name = "flowkernel.local-workers", havingValue = "true")
class LocalWorkers {
    private final Map<String, Process> workers = new HashMap<>();
    private final Dispatcher dispatcher;
    private final String executable;
    private boolean stopped;

    LocalWorkers(Dispatcher dispatcher, @Value("${FLOWKERNEL_WORKER}") String executable) {
        this.dispatcher = dispatcher;
        this.executable = executable;
    }

    @Scheduled(fixedDelay = 3000)
    synchronized void supervise() throws IOException {
        if (stopped) return;
        for (String name : List.of("alpha", "beta")) {
            Process previous = workers.get(name);
            if (previous != null && previous.isAlive()) continue;
            ProcessBuilder builder = new ProcessBuilder(executable, "serve", name);
            builder.environment().remove("SPRING_DATASOURCE_PASSWORD");
            builder.environment().remove("FLOWKERNEL_MASTER_KEY");
            builder.environment().remove("FLOWKERNEL_WEBHOOK_SECRET");
            builder.environment().remove("FLOWKERNEL_ADMIN_PASSWORD");
            builder.environment().remove("FLOWKERNEL_CI_PASSWORD");
            builder.environment().remove("FLOWKERNEL_METRICS_TOKEN");
            builder.environment().remove("FLOWKERNEL_SOURCES");
            builder.environment().remove("FLOWKERNEL_REMOTE_WORKERS");
            builder.environment().remove("FLOWKERNEL_MTLS_DIR");
            builder.environment().remove("FLOWKERNEL_WORKER_TLS");
            builder.environment().remove("FLOWKERNEL_GITHUB_HOOKS");
            builder.environment().remove("FLOWKERNEL_NOTIFICATIONS");
            builder.environment().remove("FLOWKERNEL_DEPLOY_TARGETS");
            builder.environment().put("FLOWKERNEL_GRPC", "127.0.0.1:" + dispatcher.port());
            builder.environment().put("FLOWKERNEL_LOCAL", "true");
            Process process = builder.inheritIO().start();
            workers.put(name, process);
            System.getLogger("workers")
                    .log(System.Logger.Level.INFO, "Started " + name + " pid=" + process.pid());
        }
    }

    @PreDestroy
    synchronized void shutdown() {
        stopped = true;
        for (Process worker : workers.values()) {
            worker.descendants().forEach(ProcessHandle::destroyForcibly);
            worker.destroyForcibly();
        }
    }
}
