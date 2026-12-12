CREATE TABLE project_secret (
    source_id text NOT NULL CHECK (source_id ~ '^[a-z][a-z0-9_-]{0,39}$'),
    name text NOT NULL CHECK (name ~ '^FK_[A-Z][A-Z0-9_]{0,47}$'),
    nonce bytea NOT NULL CHECK (octet_length(nonce)=12),
    ciphertext bytea NOT NULL CHECK (octet_length(ciphertext) BETWEEN 24 AND 4112),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (source_id,name)
);
