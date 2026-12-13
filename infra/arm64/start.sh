#!/bin/sh
set -eu
cd "$(dirname "$0")"
case "$(uname -m)" in aarch64|arm64) ;; *) echo 'Linux ARM64 required' >&2; exit 1;; esac
sha256sum -c SHA256SUMS
# Non-root container users need access even after extraction with umask 077.
chmod 755 grafana grafana/dashboards grafana/provisioning grafana/provisioning/*/ prometheus
chmod 644 init-db.sh prometheus/*.yml grafana/dashboards/*.json grafana/provisioning/*/*.yaml
if [ ! -f .env ]; then sh init.sh; fi
test -s private/metrics-token
docker compose config --quiet
docker compose up --build -d --wait --wait-timeout 300
docker compose ps
curl -fsS http://127.0.0.1:8787/ >/dev/null
echo 'FlowKernel started on 127.0.0.1:8787. Grafana uses 127.0.0.1:3000.'
