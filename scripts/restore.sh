#!/bin/sh
# Puts a backup into an EMPTY database and brings the photos back: scripts/restore.sh backups/veya-....dump
# Needs the same variables as backup.sh, also the same DATA_KEY. With Docker see docs/ARCHITECTURE.md.
set -eu
dump=$1
tables=$(psql -Atc "SELECT count(*) FROM pg_tables WHERE schemaname = 'veya'")
if [ "$tables" != 0 ]; then
  echo "The database is not empty. Nothing was changed." >&2
  exit 1
fi
psql -qc "DO \$\$ BEGIN CREATE ROLE veya_app NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END \$\$"
case "$dump" in
  *.enc)
    plain=$(mktemp)
    trap 'rm -f "$plain"' EXIT
    export BACKUP_PASSWORD="${DATA_KEY%%,*}"
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSWORD -in "$dump" -out "$plain" || { echo "Wrong DATA_KEY. Nothing was changed." >&2; exit 1; }
    dump=$plain ;;
esac
pg_restore --exit-on-error --single-transaction --no-owner -d "$PGDATABASE" "$dump"
mkdir -p "$IMAGES_DIR"
cp -R "$BACKUP_DIR/images/." "$IMAGES_DIR/"
echo "Restored. Now run the migrations: they also set the password of veya_app."
