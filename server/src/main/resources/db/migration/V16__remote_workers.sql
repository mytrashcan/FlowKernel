ALTER TABLE ci_build
    ADD COLUMN target_worker text,
    ADD COLUMN target_platform text,
    ADD CONSTRAINT complete_target CHECK ((target_worker IS NULL) = (target_platform IS NULL));
