CREATE TABLE job (
    name text PRIMARY KEY
);
INSERT INTO job VALUES ('success'), ('slow'), ('failure'), ('inventory');

CREATE TABLE job_run (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    job text NOT NULL REFERENCES job(name),
    status text NOT NULL DEFAULT 'QUEUED' CHECK (status IN
        ('QUEUED','RUNNING','SUCCEEDED','FAILED','TIMED_OUT','INTERRUPTED','CANCELLED')),
    created_at timestamptz NOT NULL DEFAULT now(),
    started_at timestamptz,
    finished_at timestamptz,
    exit_code integer,
    elapsed_ms bigint,
    output text NOT NULL DEFAULT ''
);
CREATE INDEX waiting_runs ON job_run(id) WHERE status='QUEUED';
