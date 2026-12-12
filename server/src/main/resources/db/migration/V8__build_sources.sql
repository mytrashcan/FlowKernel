ALTER TABLE ci_build
    ADD COLUMN source_id text NOT NULL DEFAULT 'flowkernel',
    ADD COLUMN branch text NOT NULL DEFAULT 'main',
    ADD COLUMN module_dir text NOT NULL DEFAULT 'worker';
CREATE INDEX ci_build_source_history ON ci_build(source_id, run_id DESC);
