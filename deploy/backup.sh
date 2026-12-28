#!/usr/bin/env bash
# Nightly online backup of the planner DB. Safe while the app runs (SQLite .backup API).
# Install: sudo apt install sqlite3 ; root cron (sudo crontab -e): 15 3 * * * /opt/life-tracker/backup.sh >> /var/log/life-tracker-backup.log 2>&1
# Env overrides: LT_DIR (default: this script's folder), LT_KEEP_DAYS (14), LT_OFFSITE (rsync target, optional),
#   LT_AGE_RECIPIENT (optional age public key: backups are encrypted, plain copies removed. sudo apt install age)
set -euo pipefail
umask 077   # backups hold password hashes + all planner data: root-only
[ "$(id -u)" -eq 0 ] || { echo "run as root (data/ belongs to the container user 1000): sudo $0" >&2; exit 1; }
LT_DIR=${LT_DIR:-$(cd "$(dirname "$0")" && pwd)}
# sqlite3's .backup takes a quoted file name: a quote or newline in the path would break it (#206)
case "$LT_DIR" in *\'*|*\"*|*$'\n'*) echo "refusing: LT_DIR has a quote or newline: $LT_DIR" >&2; exit 1 ;; esac
KEEP=${LT_KEEP_DAYS:-14}
DB="$LT_DIR/data/app.db"
OUT="$LT_DIR/data/backups"
[ -f "$DB" ] || { echo "no db at $DB" >&2; exit 1; }
# data/ belongs to the container user: a symlink there would make root write somewhere else
for p in "$LT_DIR/data" "$OUT" "$DB" "$DB-wal" "$DB-shm"; do [ -L "$p" ] && { echo "refusing: $p is a symlink" >&2; exit 1; }; done
mkdir -p "$OUT"
ts=$(date +%F-%H%M%S)
f="$OUT/app-$ts.db"
up_tmp="$OUT/uploads-$ts.tar.gz.tmp"
db_owner=$(stat -c '%u:%g' "$DB")
done_ok=0
cleanup() {
  # Preserve container user ownership on WAL/SHM files sqlite3 may create while running as root (umask 077)
  for w in "$DB-wal" "$DB-shm"; do
    if [ -f "$w" ] && [ ! -L "$w" ]; then chown -h "$db_owner" "$w" 2>/dev/null || true; fi
  done
  if [ "$done_ok" != 1 ]; then
    rm -f "$f" "$up_tmp"
    # encrypted setup: nothing plain or half-written may stay for the next off-site copy
    if [ -n "${LT_AGE_RECIPIENT:-}" ]; then rm -f "$f.gz" "$f.gz.age" "$OUT/uploads-$ts.tar.gz" "$OUT/uploads-$ts.tar.gz.age"; fi
  fi
}
trap cleanup EXIT
sqlite3 -cmd ".timeout 5000" "$DB" ".backup '$f'"   # $f has no quotes: LT_DIR checked above + date
[ "$(sqlite3 "$f" 'PRAGMA integrity_check')" = ok ] || { echo "integrity check failed: $f" >&2; rm -f "$f"; exit 1; }
gzip "$f"
# uploads (v2): same timestamp, .tmp left out. Missing folder = nothing uploaded yet.
if [ -d "$LT_DIR/data/uploads" ]; then
  tar_rc=0
  tar -C "$LT_DIR/data" --exclude='uploads/.tmp' -czf "$up_tmp" uploads || tar_rc=$?
  if [ "$tar_rc" -eq 1 ]; then
    echo "warning: uploads changed while archiving (tar exit 1); continuing backup" >&2
  elif [ "$tar_rc" -ne 0 ]; then
    exit "$tar_rc"
  fi
  mv "$up_tmp" "$OUT/uploads-$ts.tar.gz"
fi
if [ -n "${LT_AGE_RECIPIENT:-}" ]; then
  for x in "$f.gz" "$OUT/uploads-$ts.tar.gz"; do
    # not a && chain: set -e would ignore a failing age there
    if [ -f "$x" ]; then age -r "$LT_AGE_RECIPIENT" -o "$x.age" "$x"; rm -f "$x"; fi
  done
fi
find "$OUT" \( -name 'app-*.db.gz*' -o -name 'app-*.db' -o -name 'uploads-*.tar.gz*' \) -mtime +"$KEEP" -delete
done_ok=1
if [ -n "${LT_OFFSITE:-}" ]; then rsync -a "$OUT/" "$LT_OFFSITE/"
else echo "WARNING: LT_OFFSITE not set: backups are only on this disk. One disk failure loses everything." >&2; fi
echo "$(date -Is) backup ok: $f.gz${LT_AGE_RECIPIENT:+.age}"
