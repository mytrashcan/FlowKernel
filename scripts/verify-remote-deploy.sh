#!/usr/bin/env bash
# Dedicated, disposable Linux CI runner only. Both services read the digest once at startup.
set -euo pipefail
python3 -B infra/remote/test_receive.py
# OpenSSH checks every parent of AuthorizedKeysFile under StrictModes.
dir=$(mktemp -d "$HOME/fk-ssh.XXXXXXXX")
export FLOWKERNEL_REMOTE_FIXTURE="$dir"
export FLOWKERNEL_REMOTE_USER="$(id -un)"
cleanup() {
  if [[ -s "$dir/pid" ]]; then sudo kill "$(cat "$dir/pid")" || true; fi
  docker rm -f fk-production >/dev/null 2>&1 || true
  docker compose -f "$dir/compose.yaml" down || true
  rm -rf -- "$dir"
}
trap cleanup EXIT
mkdir "$dir"/{staging,production}
cat > "$dir/service.py" <<'PY'
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import hashlib

release = Path("/app/release")
digest = hashlib.sha256(release.read_bytes()).hexdigest() if release.exists() else "-"

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("X-FlowKernel-SHA256", digest)
        self.end_headers()

HTTPServer(("", 8000), Handler).serve_forever()
PY
cat > "$dir/compose.yaml" <<'YAML'
name: fk-staging
services:
  web:
    image: python:3.13-slim
    command: python /service.py
    ports: ["127.0.0.1:19191:8000"]
    volumes: ["./staging:/app:ro", "./service.py:/service.py:ro"]
YAML
docker compose -f "$dir/compose.yaml" up -d --pull never
docker run -d --name fk-production -p 127.0.0.1:19192:8000 \
  -v "$dir/production:/app:ro" -v "$dir/service.py:/service.py:ro" python:3.13-slim python /service.py
ssh-keygen -q -t ed25519 -N '' -f "$dir/host"
echo "[127.0.0.1]:19222 $(cat "$dir/host.pub")" > "$dir/known_hosts"
for slot in staging production; do
  ssh-keygen -q -t ed25519 -N '' -f "$dir/$slot.key"
  service="--service fk-production"
  if [[ $slot == staging ]]; then service="--service web --compose $dir/compose.yaml"; fi
  cmd="/usr/bin/python3 -I $PWD/infra/remote/receive.py --slot $slot --state $dir/$slot.state --file $dir/$slot/release $service"
  echo "restrict,command=\"$cmd\" $(cat "$dir/$slot.key.pub")" >> "$dir/keys"
done
cat > "$dir/sshd_config" <<EOF
ListenAddress 127.0.0.1
Port 19222
HostKey $dir/host
PidFile $dir/pid
AuthorizedKeysFile $dir/keys
AllowUsers $FLOWKERNEL_REMOTE_USER
AuthenticationMethods publickey
DisableForwarding yes
UsePAM yes
EOF
sudo mkdir -p /run/sshd
sudo /usr/sbin/sshd -f "$dir/sshd_config"
# Prove key restrictions and transport before starting the longer API drill.
for slot in staging production; do
  result=$(ssh -F /dev/null -T -oBatchMode=yes -oIdentitiesOnly=yes \
    -oStrictHostKeyChecking=yes -oUserKnownHostsFile="$dir/known_hosts" \
    -i "$dir/$slot.key" -p 19222 "$FLOWKERNEL_REMOTE_USER@127.0.0.1" invalid 2>&1) && exit 1
  if [[ $result != *"deployment rejected"* ]]; then echo "$result"; exit 1; fi
done
node scripts/verify-sources.mjs
