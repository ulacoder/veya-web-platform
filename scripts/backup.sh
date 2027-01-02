#!/bin/sh
# One backup: the database, then the photos. Photos never change after they are saved, so only new ones are copied.
# Needs PGHOST, PGUSER, PGDATABASE, PGPASSWORD (the owner of the tables), IMAGES_DIR and BACKUP_DIR.
# With DATA_KEY the copy of the database is encrypted too. The photos already are.
set -eu
file="$BACKUP_DIR/veya-$(date +%Y%m%d-%H%M%S).dump"
if [ -n "${DATA_KEY:-}" ]; then
  plain=$(mktemp)
  trap 'rm -f "$plain"' EXIT
  pg_dump -Fc -f "$plain"
  file="$file.enc"
  export BACKUP_PASSWORD="${DATA_KEY%%,*}"
  openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSWORD -in "$plain" -out "$file.part"
else
  pg_dump -Fc -f "$file.part"
fi
mv "$file.part" "$file"
mkdir -p "$BACKUP_DIR/images"
cp -Rn "$IMAGES_DIR/." "$BACKUP_DIR/images/" 2>/dev/null || cp -Ru "$IMAGES_DIR/." "$BACKUP_DIR/images/"

# Photos of screenings that were removed for good leave the copy as well.
known="$BACKUP_DIR/.known"
psql -Atc "SELECT clinic_id || '/' || id FROM veya.screenings" > "$known"
if [ -s "$known" ]; then
  (cd "$BACKUP_DIR/images" && find . -mindepth 2 -maxdepth 2 -type d) | sed 's:^\./::' | while read -r folder; do
    grep -qxF "$folder" "$known" || rm -r "${BACKUP_DIR:?}/images/$folder"
  done
fi
rm "$known"

ls -t "$BACKUP_DIR"/veya-*.dump "$BACKUP_DIR"/veya-*.dump.enc 2>/dev/null | tail -n +31 | xargs -r rm
psql -qc "UPDATE veya.heartbeats SET at = now() WHERE name = 'backup'"
echo "Saved $file"
