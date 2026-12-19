package dev.flowkernel;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

@Component
class BuildNotifications {
    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final Map<String, NotificationTarget> targets;
    private final AtomicBoolean busy = new AtomicBoolean();
    private volatile boolean ready;

    BuildNotifications(
            JdbcTemplate db,
            TransactionTemplate tx,
            @Value("${FLOWKERNEL_NOTIFICATIONS:}") String file) {
        this.db = db;
        this.tx = tx;
        targets = NotificationTarget.load(file);
    }

    @EventListener(ApplicationReadyEvent.class)
    void activate() {
        tx.executeWithoutResult(
                status -> {
                    db.update("DELETE FROM notification_target");
                    targets.forEach(
                            (route, t) ->
                                    db.update(
                                            "INSERT INTO"
                                                + " notification_target(route,source_id,failures_only)"
                                                + " VALUES (?,?,?)",
                                            route,
                                            t.source(),
                                            t.failuresOnly()));
                    db.update(
                            "UPDATE build_notification SET state='DISABLED' WHERE state='PENDING'"
                                    + " AND NOT EXISTS(SELECT FROM notification_target t WHERE"
                                    + " t.route=build_notification.route)");
                });
        ready = true;
    }

    @Scheduled(fixedDelay = 1000)
    void dispatch() {
        if (!ready || targets.isEmpty() || !busy.compareAndSet(false, true)) return;
        Thread.startVirtualThread(
                () -> {
                    try {
                        for (int i = 0; i < 16; i++) {
                            if (!deliverOne()) break;
                        }
                    } catch (RuntimeException e) {
                        System.getLogger("notifications")
                                .log(System.Logger.Level.WARNING, "Notification queue unavailable");
                    } finally {
                        busy.set(false);
                    }
                });
    }

    record Delivery(long run, String route, int attempt, String text) {}

    boolean deliverOne() {
        // Claim in one statement. Never hold a transaction open during network I/O.
        var pending =
                db.query(
                        """
                        WITH candidate AS (
                        SELECT run_id,route FROM build_notification WHERE state='PENDING' AND due_at<=now()
                        ORDER BY due_at,run_id LIMIT 1 FOR UPDATE SKIP LOCKED
                        )
                        UPDATE build_notification n SET attempts=n.attempts+1,due_at=now()+interval '2 minutes'
                        FROM candidate c JOIN ci_build b ON b.run_id=c.run_id JOIN job_run r ON r.id=b.run_id
                        WHERE n.run_id=c.run_id AND n.route=c.route
                        RETURNING n.run_id,n.route,n.attempts,b.source_id,b.revision,r.status
                        """,
                        (rs, i) ->
                                new Delivery(
                                        rs.getLong(1),
                                        rs.getString(2),
                                        rs.getInt(3),
                                        "FlowKernel | "
                                                + rs.getString(4)
                                                + " #"
                                                + rs.getLong(1)
                                                + " | "
                                                + rs.getString(6)
                                                + " | "
                                                + rs.getString(5).substring(0, 12)));
        if (pending.isEmpty()) return false;
        var job = pending.getFirst();
        var target = targets.get(job.route());
        boolean sent = false;
        try {
            if (target != null && job.attempt() <= 4) sent = target.send(job.text());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (Exception e) {
            /* URLs and SMTP failures may include credentials. */
        }
        String state =
                target == null
                        ? "DISABLED"
                        : sent ? "SENT" : job.attempt() >= 4 ? "FAILED" : "PENDING";
        db.update(
                """
                UPDATE build_notification SET state=?,due_at=now()+? * interval '1 second'
                WHERE run_id=? AND route=? AND attempts=? AND state='PENDING'
                """,
                state,
                job.attempt() * job.attempt() * 10,
                job.run(),
                job.route(),
                job.attempt());
        if (state.equals("FAILED"))
            System.getLogger("notifications")
                    .log(
                            System.Logger.Level.WARNING,
                            "Notification retries exhausted for build " + job.run());
        return true;
    }
}
