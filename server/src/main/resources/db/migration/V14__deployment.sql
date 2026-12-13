CREATE TABLE deployment (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    run_id bigint NOT NULL REFERENCES ci_build(run_id) ON DELETE CASCADE,
    source_id text NOT NULL,
    revision text NOT NULL,
    sha256 text NOT NULL,
    environment text NOT NULL CHECK (environment IN ('development','staging','production')),
    target_hash text NOT NULL,
    requested_by text NOT NULL,
    requested_at timestamptz NOT NULL DEFAULT now(),
    decided_by text,
    decided_at timestamptz,
    finished_at timestamptz,
    previous_id bigint,
    status text NOT NULL DEFAULT 'PENDING' CHECK (status IN
      ('PENDING','REJECTED','DEPLOYING','SUCCEEDED','FAILED','ROLLED_BACK','ROLLBACK_FAILED')),
    detail text
);
CREATE UNIQUE INDEX deployment_open ON deployment(source_id,environment)
    WHERE status IN ('PENDING','DEPLOYING','ROLLBACK_FAILED');
CREATE INDEX deployment_history ON deployment(source_id,id DESC);
