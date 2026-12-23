#!/bin/bash
# Configure only the isolated pilot and recovery fixtures.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]]
[[ $COMPOSE_PROJECT_NAME == fk-pilot || $COMPOSE_PROJECT_NAME == fk-migration ]]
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
