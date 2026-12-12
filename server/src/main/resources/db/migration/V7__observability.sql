CREATE INDEX job_run_completion ON job_run(finished_at) WHERE finished_at IS NOT NULL;
CREATE INDEX job_run_pending ON job_run(status,available_at) WHERE status IN ('QUEUED','RUNNING','WAITING');
