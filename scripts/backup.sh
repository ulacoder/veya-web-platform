#!/bin/sh
# One backup: the database, then the photos. Photos never change after they are saved, so only new ones are copied.
# Needs PGHOST, PGUSER, PGDATABASE, PGPASSWORD (the owner of the tables), IMAGES_DIR and BACKUP_DIR.
set -eu
file="$BACKUP_DIR/veya-$(date +%Y%m%d-%H%M%S).dump"
pg_dump -Fc -f "$file.part"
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

ls -t "$BACKUP_DIR"/veya-*.dump | tail -n +31 | xargs -r rm
echo "Saved $file"
