#!/bin/bash
# Disposable identities for the isolated destination runner. Never transfer these directories.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && $MIGRATION_PHASE == restore ]]
umask 077
mkdir .data/tls
cd .data/tls
mkdir issuer controller
run_worker_tool() {
    docker run --rm --network none --user "$(id -u):$(id -g)" \
        -v "$PWD:/provision" -w /provision --entrypoint /opt/flowkernel/worker "$FLOWKERNEL_IMAGE" "$@"
}
openssl req -new -x509 -nodes -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 \
    -days 30 -subj /CN=drill -addext basicConstraints=critical,CA:TRUE \
    -addext keyUsage=critical,keyCertSign,cRLSign -out issuer/ca.pem -keyout issuer/ca.key
openssl req -new -nodes -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 \
    -subj /CN=app -out server.csr -keyout controller/server.key
printf 'subjectAltName=DNS:app\nextendedKeyUsage=serverAuth\n' > ext
openssl x509 -req -in server.csr -CA issuer/ca.pem -CAkey issuer/ca.key \
    -CAcreateserial -days 7 -extfile ext -out controller/server.pem
digest=$(printf '%s' "$FLOWKERNEL_TOKEN" | sha256sum | cut -d' ' -f1)
run_worker_tool registry add - controller/workers.json edge linux/arm64 "$digest" mtls flowkernel
run_worker_tool registry list controller/workers.json
run_worker_tool cert request edge client
run_worker_tool cert issue edge controller/workers.json client/worker.csr issuer client/worker.pem > controller/pins
cp issuer/ca.pem controller/clients.pem
cp issuer/ca.pem client/controllers.pem
# The application and the worker run as 10001 in separate containers.
sudo chown -R 10001:10001 controller client
cat > ../transport.yaml <<'EOF'
services:
  app:
    volumes:
      - ${PWD}/.data/tls/controller:/identity:ro
    environment:
      FLOWKERNEL_REMOTE_WORKERS: /identity/workers.json
      FLOWKERNEL_MTLS_DIR: /tmp/transport
    entrypoint:
      - /bin/sh
      - -ec
      - |
        umask 077
        mkdir -p /tmp/transport
        cp /identity/* /tmp/transport/
        printf '%s 9798\n' "$$(hostname -i | cut -d' ' -f1)" > /tmp/transport/listen
        exec java -jar /opt/flowkernel/server.jar --flowkernel.local-workers=true
EOF
