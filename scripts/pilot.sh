#!/bin/bash
# The Git origin and deployment directory exist only on this disposable runner.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]]
[[ $(uname -m) == aarch64 && ! -e .data ]]
export COMPOSE_PROJECT_NAME=fk-pilot FLOWKERNEL_IMAGE=flowkernel-local:pilot
export COMPOSE_FILE="$PWD/infra/quickstart/compose.yaml:$PWD/.data/pilot.yaml"
test -z "$(docker volume ls -q --filter label=com.docker.compose.project=fk-pilot)"
for key in DB_ROOT_PASSWORD DB_PASSWORD WORKER_TOKEN METRICS_TOKEN CONSOLE_PASSWORD; do
    export "$key=$(openssl rand -hex 32)"
done
mkdir -p .data/target
sudo chown 10001:10001 .data/target
cat > .data/sources.json <<EOF
[{"id":"pilot","origin":"/home/flow/src","branch":"pilot","module":"worker"}]
EOF
cat > .data/targets.json <<EOF
[{"source":"pilot","environment":"production","file":"/pilot/worker","health":"http://127.0.0.1:8181/health"}]
EOF
cat > .data/pilot.yaml <<EOF
services:
  app:
    environment:
      FLOWKERNEL_SOURCES: /sources.json
      FLOWKERNEL_DEPLOY_TARGETS: /targets.json
    volumes:
      - "$PWD/.data/sources.json:/sources.json:ro"
      - "$PWD/.data/targets.json:/targets.json:ro"
      - "$PWD/.data/target:/pilot"
EOF
sh quickstart.sh build
docker image inspect "$FLOWKERNEL_IMAGE" --format '{{.Id}}'
docker compose up -d --wait --wait-timeout 240 app
python3 scripts/pilot.py | tee .data/report.md
cat .data/report.md >> "$GITHUB_STEP_SUMMARY"
