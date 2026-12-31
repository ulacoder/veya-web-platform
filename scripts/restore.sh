#!/bin/sh
# Puts a backup into an EMPTY database and brings the photos back: scripts/restore.sh backups/veya-....dump
# Needs the same variables as backup.sh. With Docker see docs/ARCHITECTURE.md.
set -eu
dump=$1
tables=$(psql -Atc "SELECT count(*) FROM pg_tables WHERE schemaname = 'veya'")
if [ "$tables" != 0 ]; then
  echo "The database is not empty. Nothing was changed." >&2
  exit 1
fi
psql -qc "DO \$\$ BEGIN CREATE ROLE veya_app NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END \$\$"
pg_restore --exit-on-error --single-transaction --no-owner -d "$PGDATABASE" "$dump"
mkdir -p "$IMAGES_DIR"
cp -R "$BACKUP_DIR/images/." "$IMAGES_DIR/"
echo "Restored. Now run the migrations: they also set the password of veya_app."
