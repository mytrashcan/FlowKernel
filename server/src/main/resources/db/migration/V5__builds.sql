INSERT INTO job(name) VALUES ('worker-ci');
CREATE TABLE ci_build (
    run_id bigint PRIMARY KEY REFERENCES job_run(id) ON DELETE CASCADE,
    revision text NOT NULL CHECK (revision ~ '^[0-9a-f]{40}$'),
    delivery uuid UNIQUE,
    sha256 text CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    artifact_size bigint CHECK (artifact_size > 0)
);
