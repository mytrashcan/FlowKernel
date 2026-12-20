ALTER TABLE worker_node
    ADD COLUMN draining boolean NOT NULL DEFAULT false,
    ADD COLUMN go_max_procs integer,
    ADD COLUMN heap_bytes bigint,
    ADD COLUMN goroutines integer;
