#!/usr/bin/env bash
# Установка «Успела» на сервер с Ubuntu 22.04 или 24.04. Можно запускать повторно: пароли и данные сохранятся.
set -euo pipefail
cd "$(dirname "$0")/.."
say() { printf '\n%s\n' "$*"; }
die() { say "✗ $*"; exit 1; }

[ "$(id -u)" = 0 ] || die "Запустите от имени root: sudo bash deploy/install.sh"

if ! docker compose version >/dev/null 2>&1; then
  say "Устанавливаю Docker, это пара минут…"
  apt-get update -q
  DEBIAN_FRONTEND=noninteractive apt-get install -yq docker.io docker-compose-v2 docker-buildx
fi

touch .env
chmod 600 .env # в файле пароли: читать может только root
old() { sed -n "s/^$1=//p" .env | tail -1; }
ask() { # переменная, вопрос, проверка, подсказка при ошибке
  local value now; now=$(old "$1")
  while :; do
    read -rp "$2${now:+ [$now]}: " value || die "Ввод прерван"
    value=${value:-$now}
    [[ $value =~ $3 ]] && break
    echo "  $4"
  done
  printf -v "$1" '%s' "$value"
}
secret() { openssl rand -hex 24; }

ask DOMAIN "Домен сайта, например uspela.ru" '^[a-z0-9.-]+\.[a-z0-9-]+$' "Только адрес, без https:// и косой черты. Домен .рф впишите в виде xn--…"
ask CITY "Город" '^.+$' "Напишите город"
ask TELEGRAM_BOT_USERNAME "Имя бота, например uspela_zapis_bot" '^@?[A-Za-z0-9_]+$' "Латинские буквы, цифры и подчёркивание"
TELEGRAM_BOT_TOKEN=$(old TELEGRAM_BOT_TOKEN)
while :; do
  read -rsp "Токен бота${TELEGRAM_BOT_TOKEN:+ [сохранён, Enter — оставить]} (на экране не виден): " value || die "Ввод прерван"; echo
  TELEGRAM_BOT_TOKEN=${value:-$TELEGRAM_BOT_TOKEN}
  [[ $TELEGRAM_BOT_TOKEN =~ ^[0-9]+:[A-Za-z0-9_-]+$ ]] && break
  echo "  Токен выглядит так: цифры, двоеточие, буквы и цифры"
done
DB_PASSWORD=$(old DB_PASSWORD); DB_PASSWORD=${DB_PASSWORD:-$(secret)}
WEBHOOK_SECRET=$(old WEBHOOK_SECRET); WEBHOOK_SECRET=${WEBHOOK_SECRET:-$(secret)}

# Остальные строки (MAX, СМС, хранилище) переносим как есть.
new=$(mktemp -p . .env.XXXXXX)
KEYS="DOMAIN CITY TELEGRAM_BOT_USERNAME TELEGRAM_BOT_TOKEN DB_PASSWORD WEBHOOK_SECRET"
grep -vE "^(${KEYS// /|})=" .env > "$new" || true
for k in $KEYS; do printf '%s=%s\n' "$k" "${!k}" >> "$new"; done
chmod 600 "$new"; mv "$new" .env

ip=$(getent ahostsv4 "$DOMAIN" | awk 'NR==1{print $1}' || true)
if [[ " $(hostname -I) " != *" ${ip:-нет} "* ]]; then
  say "! Домен $DOMAIN сейчас ведёт на «${ip:-никуда}», а адреса этого сервера: $(hostname -I)"
  echo "  Поправьте A-запись у продавца домена. Сайт откроется, когда она обновится: от 10 минут до суток."
fi

say "Собираю и запускаю, это несколько минут…"
docker compose up -d --build --wait || { docker compose logs --tail 30 app; die "Приложение не запустилось. Причина в строках выше"; }

say "Проверяю Telegram…"
for _ in 1 2 3 4 5; do
  sleep 4
  if out=$(docker compose exec -T app node server/check-telegram.js); then break; fi
done
echo "$out"
say "Приложение запущено. Сайт: https://$DOMAIN"
echo "Дальше: напишите боту /start, выберите роль, затем выполните: bash deploy/admin.sh"
