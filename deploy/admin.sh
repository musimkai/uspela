#!/usr/bin/env bash
# Делает человека проверяющим: он публикует мастеров и отвечает на обращения.
set -euo pipefail
cd "$(dirname "$0")/.."
sql() { docker compose exec -T db psql -U uspela -d uspela -v ON_ERROR_STOP=1 "$@" </dev/null; }
echo "Последние, кто писал боту или входил на сайт:"
sql -c "SELECT u.id AS \"Номер\", u.name AS \"Имя\", a.messenger AS \"Где\", u.is_admin AS \"Проверяющий\"
        FROM users u JOIN messenger_accounts a ON a.user_id = u.id ORDER BY u.id DESC LIMIT 20"
read -rp "Номер того, кто будет проверять мастеров: " id
[[ $id =~ ^[0-9]+$ ]] || { echo "Нужен номер из первого столбца"; exit 1; }
name=$(sql -Atqc "UPDATE users SET is_admin = true WHERE id = $id RETURNING name")
[ -n "$name" ] || { echo "Человека с таким номером нет"; exit 1; }
echo "Готово: $name. Ссылка на управление появится в профиле на сайте."
