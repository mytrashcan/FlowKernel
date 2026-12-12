CREATE TABLE project_grant (
    username text NOT NULL REFERENCES operator_account(username) ON DELETE CASCADE,
    source_id text NOT NULL CHECK (source_id ~ '^[a-z][a-z0-9_-]{0,39}$'),
    role text NOT NULL CHECK (role IN ('VIEWER','OPERATOR')),
    PRIMARY KEY (username,source_id)
);
