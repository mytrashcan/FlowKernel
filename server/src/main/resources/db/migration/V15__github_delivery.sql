CREATE TABLE github_delivery (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source_id text NOT NULL,
    delivery uuid NOT NULL,
    payload_hash text NOT NULL,
    repository text NOT NULL,
    event text NOT NULL,
    branch text NOT NULL,
    revision text NOT NULL,
    pr_number integer,
    base_branch text,
    received_at timestamptz NOT NULL DEFAULT now(),
    state text NOT NULL DEFAULT 'RECEIVED',
    run_id bigint UNIQUE REFERENCES ci_build(run_id) ON DELETE CASCADE,
    attempts integer NOT NULL DEFAULT 0,
    next_at timestamptz NOT NULL DEFAULT now(),
    reported text,
    report_attempts integer NOT NULL DEFAULT 0,
    UNIQUE(source_id,delivery),
    UNIQUE(source_id,payload_hash)
);
CREATE INDEX github_pending ON github_delivery(next_at,id) WHERE state IN ('RECEIVED','QUEUED');
CREATE INDEX github_source ON github_delivery(source_id,id DESC);
