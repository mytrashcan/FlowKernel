#!/bin/sh
set -eu
if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "$1" != --keep-stopped ]; }; then
    echo "Usage: sh backup.sh [--keep-stopped]" >&2
    exit 2
fi
cd "$(dirname "$0")"
umask 077
mkdir -p backups
target="backups/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir "$target.tmp"
docker compose ps --status running --services | grep -qx app
if [ "$#" -eq 0 ]; then
    trap 'docker compose start app' EXIT
else
    echo 'Cutover backup: the app will stay stopped, including on backup failure.' >&2
fi
trap 'exit 1' INT TERM
docker compose stop -t 60 app
running=$(docker compose ps --status running --services)
if printf '%s\n' "$running" | grep -qx app; then
    echo 'Controller is still running' >&2
    exit 1
fi
docker compose exec -T db pg_dump -U flowkernel -d flowkernel -Fc -n flowkernel --no-acl > "$target.tmp/database.dump"
docker compose run --rm --no-deps -T --entrypoint tar app -C /var/lib/flowkernel -czf - builds > "$target.tmp/builds.tar.gz"
docker compose exec -T db pg_restore --list < "$target.tmp/database.dump" >/dev/null
tar -tzf "$target.tmp/builds.tar.gz" >/dev/null
(cd "$target.tmp" && sha256sum database.dump builds.tar.gz > SHA256SUMS)
mv -T "$target.tmp" "$target"
echo "Saved $target"
