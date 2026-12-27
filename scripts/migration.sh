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
bash scripts/pilot-config.sh
export COMPOSE_FILE="$COMPOSE_FILE:$PWD/.data/pilot.yaml"
sh quickstart.sh build
docker compose up -d --wait db
if [[ $1 == restore ]]; then
    [[ $STOPPED_AT =~ ^[0-9]+$ ]]
    restore_at=$(date +%s)
    echo "$EXPECTED_SHA  transfer.tar" | sha256sum -c -
    mkdir .data/restore
    tar -xf transfer.tar -C .data/restore
    (cd .data/restore && sha256sum -c SHA256SUMS)
    cp .data/restore/receipt.json .data/
    test "$(docker compose exec -T db psql -U flowkernel -d flowkernel -Atc "SELECT count(*) FROM pg_namespace WHERE nspname='flowkernel'")" = 0
    docker compose run --rm --no-deps -T --entrypoint sh app -ec 'cd /var/lib/flowkernel && test -z "$(ls -A builds)" && tar -xzf -' < .data/restore/builds.tar.gz
    docker compose exec -T db pg_restore --single-transaction --exit-on-error --no-owner --no-acl -U flowkernel -d flowkernel < .data/restore/database.dump
    docker compose run --rm --no-deps -T --entrypoint sh app -ec \
        'test ! -e /pilot/worker && cat > /pilot/worker' < .data/restore/installed-worker
    restored=$(date +%s)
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
start_origin() {
    docker run -d --name mock-origin --network "container:$(docker compose ps -q app)" \
        -v "$PWD/scripts:/fixture/scripts:ro" -v "$PWD/examples:/fixture/examples:ro" \
        -v "$PWD/.data/trust:/trust" node:22-bookworm node /fixture/scripts/migration-git.mjs
    for i in {1..30}; do
        test ! -s .data/trust/ca.crt || return 0
        sleep 1
    done
    docker logs mock-origin
    exit 1
}

check_service() {
    if ! python3 scripts/verify-quickstart.py; then
        if [[ $1 == restore ]]; then docker logs --tail 10 edge; fi
        exit 1
    fi
}

cutover() {
    # Read a new copy from the live mount on each host and after the restart.
    docker compose exec -T app cat /pilot/worker > .data/observed-worker
    FK_PASSWORD="$CONSOLE_PASSWORD" python3 infra/arm64/check-cutover.py "$@" --installed .data/observed-worker
}

start_origin
if [[ $1 == restore ]]; then
    cutover check .data/restore/cutover.json
fi
check_service "$1"
if [[ $1 == restore ]]; then
    completed=$(python3 -c 'import json; print(json.load(open(".data/checkpoint.json"))["completed"])')
    cutover prove .data/restore/cutover.json --worker edge --run "$completed"
    verified=$(date +%s)
    docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}' edge "$(docker compose ps -q app)"
    # The mock Git server shares the controller's network namespace. Replace it too.
    docker rm -f mock-origin
    mv .data/trust/ca.crt .data/previous-ca.crt
    original=$(docker compose ps -q app)
    worker_identity() {
        python3 scripts/soak-probe.py "$(docker inspect -f '{{.State.Pid}}' edge)" edge |
            python3 -c 'import json,sys; row=json.load(sys.stdin); assert row["arch"]=="aarch64" and row["rssKiB"]>0; print(row["process"])'
    }
    observed_worker=$(worker_identity)
    edge_started=$(docker inspect -f '{{.State.StartedAt}}' edge)
    python3 scripts/migration-pilot.py
    restart_at=$(cat .data/killed-at)
    test "$(docker inspect -f '{{.State.ExitCode}}' "$original")" = 137
    docker compose up -d --no-deps --force-recreate --wait --wait-timeout 240 app
    test "$(docker compose ps -q app)" != "$original"
    start_origin
    export MIGRATION_PHASE=restart
    check_service restore
    resumed=$(python3 -c 'import json; print(json.load(open(".data/checkpoint.json"))["pending"])')
    test "$(docker inspect -f '{{.State.StartedAt}}' edge)" = "$edge_started"
    test "$(worker_identity)" = "$observed_worker"
    restart_verified=$(date +%s)
    python3 scripts/migration-pilot.py | tee -a "$GITHUB_STEP_SUMMARY"
    cutover prove .data/restore/cutover.json --worker edge --run "$resumed"
    recovered=$(date +%s)
    {
        echo
        echo '### ARM64 recovery drill'
        echo "Controller kill to verified rollback and queue recovery: $((recovered - restart_at)) s"
        echo
        echo "Source cutover start to verified destination (includes CI scheduling and builds): $((verified - STOPPED_AT)) s"
        echo "Destination verification, extraction and database restore: $((restored - restore_at)) s"
        echo "Restore start to authenticated Git, downloads and new mTLS build: $((verified - restore_at)) s"
        echo "Controller kill to verified queued build: $((restart_verified - restart_at)) s"
    } | tee -a "$GITHUB_STEP_SUMMARY"
    docker stop edge
    docker stop mock-origin
else
    python3 scripts/migration-pilot.py | tee -a "$GITHUB_STEP_SUMMARY"
    read -r good repeat rollback < <(python3 -c 'import json; p=json.load(open(".data/pilot.json")); print(p["good"], p["runs"][1]["run_id"], p["bad"])')
    cutover capture .data/cutover.json --source flowkernel --private private --pilot pilot "$good" "$repeat" "$rollback"
    docker stop mock-origin
    echo "stopped_at=$(date +%s)" >> "$GITHUB_OUTPUT"
    sh infra/arm64/backup.sh --keep-stopped
    running=$(docker compose ps --status running --services)
    [[ $running == db ]]
    backups=(infra/arm64/backups/*Z)
    test "${#backups[@]}" = 1
    python3 infra/arm64/verify-backup.py "${backups[0]}"
    docker compose run --rm --no-deps -T --entrypoint cat app /pilot/worker > .data/installed-worker
    tar -cf transfer.tar -C "$PWD/.data" receipt.json cutover.json pilot.json installed-worker -C "$PWD/${backups[0]}" database.dump builds.tar.gz SHA256SUMS
    echo "digest=$(sha256sum transfer.tar | cut -d' ' -f1)" >> "$GITHUB_OUTPUT"
fi
