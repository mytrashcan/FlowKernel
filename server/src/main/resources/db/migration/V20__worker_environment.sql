ALTER TABLE worker_node
    ADD COLUMN go_installed boolean,
    ADD COLUMN docker_reachable boolean,
    ADD COLUMN cache_configured boolean;
