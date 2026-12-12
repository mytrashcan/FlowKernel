CREATE TABLE managed_source (
    id text PRIMARY KEY CHECK (id ~ '^[a-z][a-z0-9_-]{0,39}$' AND id <> 'flowkernel'),
    origin text NOT NULL CHECK (origin LIKE 'https://%'),
    branch text NOT NULL,
    module_dir text NOT NULL,
    image text NOT NULL CHECK (image <> ''),
    enabled boolean NOT NULL DEFAULT true,
    nonce bytea,
    ciphertext bytea,
    generation bigint NOT NULL DEFAULT 1,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((nonce IS NULL AND ciphertext IS NULL) OR
        (nonce IS NOT NULL AND ciphertext IS NOT NULL AND octet_length(nonce)=12 AND octet_length(ciphertext)>16))
);
