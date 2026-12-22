#!/bin/sh
# Run the real backup entry point with a fake Compose command in a disposable directory.
set -eu
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
cp infra/arm64/backup.sh "$root/"
cat > "$root/docker" <<'EOF'
#!/bin/sh
set -eu
echo "$*" >> calls
case "$*" in
    "compose ps --status running --services")
        echo db
        if [ -e running ] || [ "$failure" = still-running ]; then echo app; fi ;;
    "compose stop -t 60 app") rm running ;;
    "compose start app") touch running ;;
    *pg_dump*) test "$failure" != dump && echo dump ;;
    *pg_restore*) cat >/dev/null ;;
    "compose run "*) tar -czf - builds ;;
    *) exit 99 ;;
esac
EOF
chmod +x "$root/docker"
cd "$root"
export PATH="$PWD:$PATH"
if sh backup.sh --typo || sh backup.sh --keep-stopped extra; then exit 1; fi
test ! -e calls
for failure in none dump still-running; do
    export failure
    for mode in default cutover; do
        mkdir "$failure-$mode"
        cp backup.sh "$failure-$mode/"
        (
            cd "$failure-$mode"
            mkdir builds
            echo retained > builds/result
            touch running
            set --
            if [ "$mode" = cutover ]; then set -- --keep-stopped; fi
            if sh backup.sh "$@"; then
                test "$failure" = none
                (cd backups/*Z && sha256sum -c SHA256SUMS)
            else
                test "$failure" != none
                test ! -e backups/*Z
            fi
            if [ "$mode" = default ]; then
                test -f running
            else
                test ! -e running
                if grep -q '^compose start app$' calls; then exit 1; fi
            fi
            if [ "$failure" = still-running ] && grep -q pg_dump calls; then exit 1; fi
        )
    done
done
echo 'Verified backup restart policy, cutover failures and argument validation.'
