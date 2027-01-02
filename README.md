# Veya: платформа

Скрининг глазного дна на приёме: снимок через насадку, ответ ИИ, заключение врача и история клиники.

Как устроено: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Таблицы: [docs/DATABASE.md](docs/DATABASE.md).

## Свой сервер

Нужны Docker и репозиторий `veya-ai-model` рядом с этой папкой.

```bash
sh scripts/setup.sh
```

Скрипт спросит адрес сайта и стоит ли всё в Казахстане, создаст `.env` со случайными паролями, запустит сайт, базу, ИИ, ежедневные копии и HTTPS, а в конце покажет код регистрации. По нему первая клиника создаёт аккаунт на странице входа.

Новая версия: `git pull && docker compose up -d --build`. Миграции применятся сами.

**Сохраните `DATA_KEY` из `.env` отдельно от сервера.** Им зашифрованы снимки и копии, без него их не открыть никому.

Письма со ссылками и сообщения о сбоях в Telegram или на почту включаются в `.env`: `SMTP_URL`, `ALERT_TELEGRAM_TOKEN` и соседние строки, пояснения в `.env.example`.

Владелец клиники забыл пароль или потерял телефон с кодами:

```bash
docker compose run --rm migrate node dist/cli.js reset-link owner@clinic.kz
docker compose run --rm migrate node dist/cli.js code-off owner@clinic.kz
```

## Резервная копия

Раз в сутки база и снимки копируются в `backups`. Эту папку нужно переносить ещё и на другой компьютер. Восстановление в пустую базу:

```bash
docker compose up -d db
docker compose run --rm -v "$PWD/scripts/restore.sh:/restore.sh:ro" -v "$(basename "$PWD")_images:/restored" -e IMAGES_DIR=/restored backup sh /restore.sh /backups/ФАЙЛ.dump.enc
docker compose up -d
```

## Разработка

Нужны Node 22, pnpm и PostgreSQL 16.

```bash
pnpm install
cp .env.example .env   # заполнить пароли, COOKIE_SECURE=false
pnpm db migrate
pnpm dev:api           # API на http://localhost:3001 (PORT в .env)
pnpm dev:worker        # очередь
pnpm dev               # страница на http://localhost:3000
```

Проверки. `TEST_DATABASE_URL` указывает на суперпользователя тестового PostgreSQL: каждый тест создаёт свою базу и удаляет её. Без этой переменной проверки сервера пропускаются.

```bash
export TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres
pnpm check && pnpm test
pnpm test:phone        # в настоящем Chrome
```

## Vercel

Без `DATABASE_URL` сайт показывает демо. Для показа с выдуманными пациентами нужны `DATABASE_URL` (роль `veya_app`), `SIGNUP_CODE` и четыре значения `S3_*`; миграции запускаются с ноутбука: `pnpm db migrate`. Что там не работает, написано в [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#где-стоит-сервер).
