ALTER TABLE ci_build
    ADD COLUMN image text NOT NULL DEFAULT '',
    ADD COLUMN artifact_name text,
    ADD CONSTRAINT safe_workflow_artifact CHECK (
        artifact_name IS NULL OR
        (image <> '' AND artifact_name ~ '^[A-Za-z0-9_][A-Za-z0-9._-]{0,119}$')
    );
