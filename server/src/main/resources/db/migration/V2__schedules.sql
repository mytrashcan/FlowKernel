CREATE TABLE job_schedule (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    job text NOT NULL REFERENCES job(name),
    cron text NOT NULL,
    priority smallint NOT NULL CHECK (priority BETWEEN 0 AND 2),
    retries smallint NOT NULL CHECK (retries BETWEEN 0 AND 3),
    next_at timestamptz,
    archived boolean NOT NULL DEFAULT false
);
CREATE INDEX due_schedules ON job_schedule(next_at) WHERE NOT archived;
ALTER TABLE job_run
    ADD COLUMN priority smallint NOT NULL DEFAULT 1 CHECK (priority BETWEEN 0 AND 2),
    ADD COLUMN retries smallint NOT NULL DEFAULT 0 CHECK (retries BETWEEN 0 AND 3),
    ADD COLUMN attempt smallint NOT NULL DEFAULT 1 CHECK (attempt BETWEEN 1 AND retries + 1),
    ADD COLUMN available_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN retry_of bigint UNIQUE REFERENCES job_run(id),
    ADD COLUMN schedule_id bigint REFERENCES job_schedule(id),
    ADD COLUMN scheduled_at timestamptz,
    ADD UNIQUE (schedule_id,scheduled_at);
DROP INDEX waiting_runs;
CREATE INDEX ready_runs ON job_run(priority DESC, id) WHERE status='QUEUED';
