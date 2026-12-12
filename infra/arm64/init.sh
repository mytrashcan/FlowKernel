#!/bin/sh
set -eu
cd "$(dirname "$0")"
umask 077
if [ -e .env ] || [ -e private ]; then
    echo 'Existing configuration found. Keep it for upgrades.' >&2
    exit 1
fi
command -v openssl >/dev/null
mkdir private
for key in DB_ROOT_PASSWORD DB_PASSWORD CONSOLE_PASSWORD WORKER_TOKEN MASTER_KEY METRICS_TOKEN GRAFANA_PASSWORD; do
    value=$(openssl rand -hex 32)
    printf '%s=%s\n' "$key" "$value" >> .env
    if [ "$key" = METRICS_TOKEN ]; then
        printf '%s' "$value" > private/metrics-token
        chmod 0444 private/metrics-token
    fi
done
echo 'Created private configuration in .env and private/.'
