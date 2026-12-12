#!/bin/sh
set -e
psql -v ON_ERROR_STOP=1 -U postgres -d postgres <<'SQL'
\getenv app_password FLOWKERNEL_DB_PASSWORD
CREATE ROLE flowkernel LOGIN PASSWORD :'app_password' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE DATABASE flowkernel OWNER flowkernel;
SQL
