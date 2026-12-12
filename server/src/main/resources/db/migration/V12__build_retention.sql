CREATE TABLE build_retention (
    source_id text PRIMARY KEY CHECK (source_id ~ '^[a-z][a-z0-9_-]{0,39}$'),
    log_days integer NOT NULL CHECK (log_days BETWEEN 0 AND 3650),
    artifact_days integer NOT NULL CHECK (artifact_days BETWEEN 0 AND 3650),
    keep_last integer NOT NULL CHECK (keep_last BETWEEN 1 AND 1000),
    enabled boolean NOT NULL DEFAULT false,
    generation bigint NOT NULL DEFAULT 1,
    CHECK (NOT enabled OR log_days + artifact_days > 0)
);

ALTER TABLE ci_build
    ADD COLUMN log_expired_at timestamptz,
    ADD COLUMN artifact_expired_at timestamptz,
    ADD COLUMN log_pending boolean NOT NULL DEFAULT false,
    ADD COLUMN artifact_pending boolean NOT NULL DEFAULT false,
    ADD COLUMN cleanup_attempted_at timestamptz;
