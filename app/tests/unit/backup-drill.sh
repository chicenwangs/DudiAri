#!/usr/bin/env bash
# Drill for deploy/backup.sh + restore.sh in a throwaway folder; docker, sqlite3, age, rsync, chown are stubs.
# Run by backup-scripts.test.ts (skipped without bash), or: bash backup-drill.sh
set -u
here=$(cd "$(dirname "$0")" && pwd)
deploy="$here/../../../deploy"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin"
export LOG="$T/calls.log"
stub() { { echo '#!/usr/bin/env bash'; cat; } > "$T/bin/$1"; chmod +x "$T/bin/$1"; }
stub id <<'S'
echo 0
S
stub docker <<'S'
echo "docker $*" >> "$LOG"
S
stub sqlite3 <<'S'
last=${@: -1}
case $last in
  .backup*) f=${last#".backup '"}; cp "${@: -2:1}" "${f%\'}" ;;
  *) echo ok ;;
esac
S
stub age <<'S'
[ "$1" = -d ] && { tail -n +2 "$4"; exit; }
[ -n "${FAIL_AGE:-}" ] && { echo partial > "$4"; exit 1; }
{ echo ENC; cat "$5"; } > "$4"
S
stub rsync <<'S'
echo "rsync $(ls "$2" | tr '\n' ' ')" >> "$LOG"
S
stub chown <<'S'
if [ -n "${FAIL_CHOWN:-}" ] && [ "$1" = -R ]; then exit 1; fi
S
export PATH="$T/bin:$PATH"

fail=0
check() { local name=$1; shift; if "$@"; then echo "ok   $name"; else echo "FAIL $name"; fail=1; fi; }
count() { ls "$LT_DIR/data/backups" 2>/dev/null | grep -c -- "$1"; }
is() { [ "$(cat "$1" 2>/dev/null)" = "$2" ]; }
box() { # a fresh install folder
  export LT_DIR="$T/$1"
  mkdir -p "$LT_DIR/data/uploads"
  echo database-one > "$LT_DIR/data/app.db"
  echo picture-one > "$LT_DIR/data/uploads/a.jpg"
  : > "$LOG"
}
backup() { bash "$deploy/backup.sh" >"$T/out" 2>&1; }
restore() { bash "$deploy/restore.sh" "$@" >"$T/out" 2>&1; }

box plain
export LT_OFFSITE="$T/offsite"
check "backup runs" backup
check "backup: one database, one uploads archive" test "$(count 'db.gz$')$(count 'tar.gz$')" = 11
check "backup: sent off the box" grep -q '^rsync app-' "$LOG"
sleep 1
check "second backup a second later" backup
check "two backups kept side by side" test "$(count 'db.gz$')$(count 'tar.gz$')" = 22

box sealed
export LT_AGE_RECIPIENT=age1test LT_AGE_IDENTITY="$T/key"
check "encrypted backup runs" backup
check "encrypted backup: no plain copy left" test "$(count 'gz$')$(count 'age$')" = 02

box broken
export FAIL_AGE=1
backup; rc=$?
check "failing encryption: non-zero exit" test "$rc" != 0
check "failing encryption: nothing sent" test ! -s "$LOG"
check "failing encryption: no plain or half file left for the next sync" test "$(ls "$LT_DIR/data/backups" | wc -l)" -eq 0
check "failing encryption: the database is untouched" is "$LT_DIR/data/app.db" database-one
unset FAIL_AGE LT_AGE_RECIPIENT LT_OFFSITE

box good
backup
src=$(ls "$LT_DIR"/data/backups/app-*.db.gz)
echo database-two > "$LT_DIR/data/app.db"
echo picture-two > "$LT_DIR/data/uploads/a.jpg"
check "restore runs" restore "$src"
check "restore: database back" is "$LT_DIR/data/app.db" database-one
check "restore: uploads back" is "$LT_DIR/data/uploads/a.jpg" picture-one
check "restore: app started from .env" grep -q '^docker compose up -d app' "$LOG"

box middle
backup
src=$(ls "$LT_DIR"/data/backups/app-*.db.gz)
echo database-two > "$LT_DIR/data/app.db"
echo wal-two > "$LT_DIR/data/app.db-wal"
echo shm-two > "$LT_DIR/data/app.db-shm"
echo picture-two > "$LT_DIR/data/uploads/a.jpg"
: > "$LOG"
export FAIL_CHOWN=1
restore "$src"; rc=$?
unset FAIL_CHOWN
check "failing restore: non-zero exit" test "$rc" != 0
check "failing restore: old database back" is "$LT_DIR/data/app.db" database-two
check "failing restore: its WAL back" is "$LT_DIR/data/app.db-wal" wal-two
check "failing restore: its SHM back" is "$LT_DIR/data/app.db-shm" shm-two
check "failing restore: old uploads back" is "$LT_DIR/data/uploads/a.jpg" picture-two
check "failing restore: old app started again" grep -q '^docker compose start app' "$LOG"

exit $fail
