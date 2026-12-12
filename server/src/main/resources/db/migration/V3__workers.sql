CREATE TABLE worker_node (
    name text PRIMARY KEY,
    platform text NOT NULL,
    last_seen timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE job_run
    ADD COLUMN worker_name text REFERENCES worker_node(name),
    ADD COLUMN lease_token uuid,
    ADD COLUMN lease_until timestamptz;
CREATE UNIQUE INDEX worker_slot ON job_run(worker_name) WHERE status='RUNNING';
CREATE VIEW run_history AS
    SELECT id,job,status,created_at,started_at,finished_at,exit_code,elapsed_ms,output,
           priority,retries,attempt,available_at,retry_of,schedule_id,scheduled_at,worker_name
    FROM job_run;
