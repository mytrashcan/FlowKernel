-- A platform alone requests the first idle, authorized remote worker.
ALTER TABLE ci_build DROP CONSTRAINT complete_target,
    ADD CONSTRAINT named_target_has_platform CHECK (target_worker IS NULL OR target_platform IS NOT NULL);
