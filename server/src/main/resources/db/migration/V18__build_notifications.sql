-- Only opaque route identities are stored. Credentials stay in the controller file.
CREATE TABLE notification_target (
    route text PRIMARY KEY,
    source_id text NOT NULL,
    failures_only boolean NOT NULL
);

CREATE TABLE build_notification (
    run_id bigint NOT NULL REFERENCES ci_build(run_id) ON DELETE CASCADE,
    route text NOT NULL,
    state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','SENT','FAILED','DISABLED')),
    attempts integer NOT NULL DEFAULT 0,
    due_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (run_id,route)
);
CREATE INDEX notification_due ON build_notification(due_at) WHERE state='PENDING';

CREATE FUNCTION enqueue_build_result() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO build_notification(run_id,route)
    SELECT b.run_id,t.route FROM ci_build b JOIN notification_target t USING(source_id)
    WHERE b.run_id=NEW.id AND (NOT t.failures_only OR NEW.status IN ('FAILED','TIMED_OUT','INTERRUPTED'))
    ON CONFLICT DO NOTHING;
    RETURN NEW;
END;
$$;

CREATE TRIGGER notify_terminal_build
AFTER UPDATE OF status ON job_run
FOR EACH ROW WHEN (NEW.job='worker-ci' AND OLD.status IN ('QUEUED','RUNNING')
                   AND NEW.status NOT IN ('QUEUED','RUNNING'))
EXECUTE FUNCTION enqueue_build_result();
