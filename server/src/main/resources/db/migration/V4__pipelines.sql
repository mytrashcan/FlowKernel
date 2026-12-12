CREATE TABLE pipeline_run (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL,
    definition text NOT NULL,
    status text NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING','SUCCEEDED','FAILED')),
    created_at timestamptz NOT NULL DEFAULT now(),
    checked_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz
);
CREATE INDEX pipeline_poll ON pipeline_run(checked_at,id) WHERE status='RUNNING';

ALTER TABLE job_run
    DROP CONSTRAINT job_run_status_check,
    ADD CHECK (status IN ('WAITING','QUEUED','RUNNING','SUCCEEDED','FAILED','TIMED_OUT',
        'INTERRUPTED','CANCELLED','SKIPPED')),
    ADD COLUMN pipeline_id bigint REFERENCES pipeline_run(id),
    ADD COLUMN step_name text,
    ADD COLUMN needs text[] NOT NULL DEFAULT '{}',
    ADD CHECK ((pipeline_id IS NULL) = (step_name IS NULL)),
    ADD UNIQUE (pipeline_id,step_name,attempt);
CREATE OR REPLACE VIEW run_history AS
    SELECT id,job,status,created_at,started_at,finished_at,exit_code,elapsed_ms,output,
           priority,retries,attempt,available_at,retry_of,schedule_id,scheduled_at,worker_name,
           pipeline_id,step_name
    FROM job_run;
