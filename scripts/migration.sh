#!/bin/bash
# GitHub-hosted ephemeral runners only. All credentials and data are synthetic.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]]
[[ $(uname -m) == aarch64 && ! -e .data && ! -e infra/arm64/backups ]]
[[ $1 == source || $1 == restore ]]
export MIGRATION_PHASE="$1" COMPOSE_PROJECT_NAME=fk-migration
export FLOWKERNEL_IMAGE=flowkernel-local:migration
export COMPOSE_FILE="$PWD/infra/quickstart/compose.yaml:$PWD/.data/migration.yaml"
test -z "$(docker volume ls -q --filter label=com.docker.compose.project=fk-migration)"
mkdir -p .data/quickstart .data/trust
for key in DB_ROOT_PASSWORD DB_PASSWORD WORKER_TOKEN METRICS_TOKEN; do
    export "$key=$(openssl rand -hex 32)"
done
# These values must be reproducible on the second runner. Never use live secrets.
export MASTER_KEY=$(printf 'mock-key-%s' "$GITHUB_RUN_ID" | sha256sum | cut -d' ' -f1)
export CONSOLE_PASSWORD=$(printf 'mock-admin-%s' "$GITHUB_RUN_ID" | sha256sum | cut -d' ' -f1)
printf 'CONSOLE_PASSWORD=%s\n' "$CONSOLE_PASSWORD" > .data/quickstart/credentials
cat > .data/migration.yaml <<EOF
services:
  app:
    environment:
      FLOWKERNEL_GIT_HOSTS: "127.0.0.1:8443"
      FLOWKERNEL_GIT_CA_FILE: /trust/ca.crt
    volumes:
      - "$PWD/.data/trust:/trust:ro"
EOF
sh quickstart.sh build
docker compose up -d --wait db
if [[ $1 == restore ]]; then
    echo "$EXPECTED_SHA  transfer.tar" | sha256sum -c -
    mkdir .data/restore
    tar -xf transfer.tar -C .data/restore
    (cd .data/restore && sha256sum -c SHA256SUMS)
    cp .data/restore/receipt.json .data/
    test "$(docker compose exec -T db psql -U flowkernel -d flowkernel -Atc "SELECT count(*) FROM pg_namespace WHERE nspname='flowkernel'")" = 0
    docker compose run --rm --no-deps -T --entrypoint sh app -ec 'cd /var/lib/flowkernel && test -z "$(ls -A builds)" && tar -xzf -' < .data/restore/builds.tar.gz
    docker compose exec -T db pg_restore --single-transaction --exit-on-error --no-owner --no-acl -U flowkernel -d flowkernel < .data/restore/database.dump
fi
if [[ $1 == restore ]]; then
    export FLOWKERNEL_TOKEN=$(openssl rand -hex 32)
    bash scripts/migration-transport.sh
    export COMPOSE_FILE="$COMPOSE_FILE:$PWD/.data/transport.yaml"
fi
docker compose up -d --wait --wait-timeout 240 app
if [[ $1 == restore ]]; then
    docker run -d --name edge --network fk-migration_default --cpus 1 --memory 2g \
        -v "$PWD/.data/tls/client:/identity:ro" -e FLOWKERNEL_TOKEN \
        -e FLOWKERNEL_GRPC=tls://app:9798 -e FLOWKERNEL_WORKER_TLS=/identity \
        --entrypoint /opt/flowkernel/worker "$FLOWKERNEL_IMAGE" serve edge
    unset FLOWKERNEL_TOKEN
fi
docker run -d --name mock-origin --network "container:$(docker compose ps -q app)" \
    -v "$PWD/scripts:/fixture/scripts:ro" -v "$PWD/examples:/fixture/examples:ro" \
    -v "$PWD/.data/trust:/trust" node:22-bookworm node /fixture/scripts/migration-git.mjs
for i in {1..30}; do
    test ! -s .data/trust/ca.crt || break
    sleep 1
done
test -s .data/trust/ca.crt || { docker logs mock-origin; exit 1; }
if ! python3 scripts/verify-quickstart.py; then
    if [[ $1 == restore ]]; then docker logs --tail 10 edge; fi
    exit 1
fi
if [[ $1 == restore ]]; then
    docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}' edge "$(docker compose ps -q app)"
    docker stop edge
fi
docker stop mock-origin
if [[ $1 == source ]]; then
    sh infra/arm64/backup.sh
    docker compose stop app
    backups=(infra/arm64/backups/*Z)
    test "${#backups[@]}" = 1
    tar -cf transfer.tar -C "$PWD/.data" receipt.json -C "$PWD/${backups[0]}" database.dump builds.tar.gz SHA256SUMS
    echo "digest=$(sha256sum transfer.tar | cut -d' ' -f1)" >> "$GITHUB_OUTPUT"
fi
