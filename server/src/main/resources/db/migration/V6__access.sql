CREATE TABLE operator_account (
    username text PRIMARY KEY CHECK (username ~ '^[a-z][a-z0-9_-]{2,31}$'),
    password_hash text NOT NULL,
    role text NOT NULL CHECK (role IN ('ADMIN','OPERATOR','VIEWER')),
    enabled boolean NOT NULL DEFAULT true,
    generation bigint NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (username <> 'admin' OR (enabled AND role='ADMIN'))
);
CREATE TABLE audit_event (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT now(),
    actor text NOT NULL,
    action text NOT NULL,
    target text,
    response_code integer NOT NULL
);
CREATE INDEX audit_actor ON audit_event(actor,id DESC);
