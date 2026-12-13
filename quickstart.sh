#!/bin/sh
set -eu
cd "$(dirname "$0")"
umask 077
unset DB_ROOT_PASSWORD DB_PASSWORD CONSOLE_PASSWORD WORKER_TOKEN MASTER_KEY METRICS_TOKEN
dir=.data/quickstart
project=${FLOWKERNEL_PROJECT:-flowkernel-demo}
port=${FLOWKERNEL_PORT:-8787}
case "$port" in ''|*[!0-9]*) echo 'Use a numeric FLOWKERNEL_PORT.' >&2; exit 1;; esac
[ "$port" -gt 0 ] && [ "$port" -le 65535 ] || exit 1
export FLOWKERNEL_PORT="$port"
case "${1:-start}" in
  password)
    test -s "$dir/credentials" || { echo 'Start FlowKernel first.' >&2; exit 1; }
    sed -n 's/^CONSOLE_PASSWORD=//p' "$dir/credentials"
    exit 0;;
  start|stop|status|build) ;;
  *) echo 'Usage: sh quickstart.sh [start|stop|status|password|build]' >&2; exit 2;;
esac
docker compose version >/dev/null
if [ -f infra/quickstart/image.txt ]; then
    FLOWKERNEL_IMAGE=$(cat infra/quickstart/image.txt)
fi
build() {
    context=$(mktemp -d "$dir/context.XXXXXXXX")
    trap 'rm -f "$context/source.bundle" "$context/Dockerfile"; rmdir "$context"' EXIT
    if [ -f infra/quickstart/source.bundle ]; then
        revision=$(cat infra/quickstart/REVISION)
        cp infra/quickstart/source.bundle "$context/"
    else
        revision=$(git rev-parse --verify HEAD)
        git bundle create "$context/source.bundle" HEAD
    fi
    cp infra/quickstart/Dockerfile "$context/"
    docker build --label "org.opencontainers.image.revision=$revision" -t "$FLOWKERNEL_IMAGE" "$context"
}
if [ -z "${FLOWKERNEL_IMAGE:-}" ]; then
    FLOWKERNEL_IMAGE="flowkernel-local:$project"
    local_build=true
else
    local_build=false
fi
export FLOWKERNEL_IMAGE
compose() {
    docker compose --env-file "$dir/credentials" -p "$project" -f infra/quickstart/compose.yaml "$@"
}
case "${1:-start}" in
  stop|status)
    test -s "$dir/credentials" || { echo 'No installation found.' >&2; exit 1; }
    if [ "$1" = stop ]; then compose stop; else compose ps; fi
    exit 0;;
esac
mkdir -p "$dir"
if [ "${1:-start}" = build ]; then
    build
    exit 0
fi
if [ ! -f "$dir/credentials" ]; then
    # A second checkout must never silently replace an existing database's keys.
    existing=$(docker volume ls -q --filter "label=com.docker.compose.project=$project")
    if [ -n "$existing" ]; then
        echo "Existing $project volumes found. Restore .data/quickstart/credentials or use a unique FLOWKERNEL_PROJECT." >&2
        exit 1
    fi
    tmp=$(mktemp "$dir/credentials.XXXXXXXX")
    for key in DB_ROOT_PASSWORD DB_PASSWORD CONSOLE_PASSWORD WORKER_TOKEN MASTER_KEY METRICS_TOKEN; do
        value=$(od -v -An -N32 -tx1 /dev/urandom | tr -d ' \n')
        test "${#value}" = 64
        printf '%s=%s\n' "$key" "$value" >> "$tmp"
    done
    ln "$tmp" "$dir/credentials" || { rm -f "$tmp"; exit 1; }
    rm -f "$tmp"
fi
if [ "$local_build" = true ]; then
    build
elif [ -f infra/quickstart/source.bundle ] && ! docker image inspect "$FLOWKERNEL_IMAGE" >/dev/null 2>&1 && ! docker pull "$FLOWKERNEL_IMAGE"; then
    echo 'Image unavailable. Building from the bundled source.' >&2
    FLOWKERNEL_IMAGE="flowkernel-local:$project"
    build
fi
compose up --wait --wait-timeout 240 -d
printf '\nFlowKernel is ready at http://127.0.0.1:%s/\nSign in as admin. Run sh quickstart.sh password to show the initial password.\n' "$port"
