#!/bin/sh
# The first start on an own server: makes .env with random passwords and starts everything.
# Needs Docker and the repository veya-ai-model next to this one.
set -eu
cd "$(dirname "$0")/.."

if [ -f .env ]; then
  echo ".env is already here, it stays as it is."
else
  printf "Address of the site, for example veya.clinic.kz (empty: localhost): "
  read -r domain
  printf "Are this server, its backups and the AI in Kazakhstan? yes/no: "
  read -r in_kazakhstan
  [ "$in_kazakhstan" = yes ] || in_kazakhstan=no
  umask 077
  cat > .env <<END
DB_PASSWORD=$(openssl rand -hex 24)
APP_DB_PASSWORD=$(openssl rand -hex 24)
DATA_KEY=$(openssl rand -hex 32)
SIGNUP=code
SIGNUP_CODE=$(openssl rand -hex 6)
DOMAIN=${domain:-localhost}
DATA_IN_KAZAKHSTAN=$in_kazakhstan
VEYA_AI_PATH=${VEYA_AI_PATH:-../veya-ai-model}
# Letters with links and messages about failures, see .env.example
SMTP_URL=
MAIL_FROM=
ALERT_EMAIL=
ALERT_TELEGRAM_TOKEN=
ALERT_TELEGRAM_CHAT=
END
fi
[ "${1:-}" = "--only-env" ] && exit 0

mkdir -p backups
docker compose up -d --build --wait web worker proxy backup ai
. ./.env
echo "Ready: https://$DOMAIN"
echo "Code for the registration of a clinic: $SIGNUP_CODE"
echo "Write DATA_KEY from .env down and keep it away from this server. Without it neither the photos nor the backups open."
