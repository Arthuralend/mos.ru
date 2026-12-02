#!/usr/bin/env bash
# Установка и обновление «Окон ЕМИАС» на Ubuntu/Debian.
#   git clone https://github.com/Arthuralend/mos.ru.git && cd mos.ru
#   sudo bash deploy/install.sh mos.klegal.ru
# Повторный запуск (после git pull) обновляет программу, данные и пароль сохраняются.
set -euo pipefail

DOMAIN="${1:-}"
PORT_SET="${PORT:-}"
PORT="${PORT:-8090}"
APP_DIR=/opt/emias-notifier
DATA_DIR=/var/lib/emias-notifier
SERVICE=emias-notifier
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

say()  { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m!!  %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31mОшибка: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "запустите через sudo"
[ -n "$DOMAIN" ] || die "укажите домен: sudo bash deploy/install.sh mos.klegal.ru"
[ -f "$SRC/src/server.js" ] || die "запускайте из папки репозитория"
command -v apt-get >/dev/null || die "нужен Ubuntu или Debian"

say "Пакеты"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates git rsync nginx certbot python3-certbot-nginx >/dev/null

NODE_MAJOR=0
command -v node >/dev/null && NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 18 ]; then
  say "Node.js 20 (NodeSource)"
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
echo "node $(node -v)"

say "Программа → $APP_DIR"
id emias >/dev/null 2>&1 || useradd --system --home "$DATA_DIR" --shell /usr/sbin/nologin emias
mkdir -p "$APP_DIR" "$DATA_DIR"
rsync -a --delete --exclude .git --exclude node_modules "$SRC/" "$APP_DIR/"
(cd "$APP_DIR" && npm ci --omit=dev --no-audit --no-fund --loglevel=error)
chown -R root:root "$APP_DIR"
chown emias:emias "$DATA_DIR"
chmod 700 "$DATA_DIR"

if ! sudo -u emias DATA_DIR="$DATA_DIR" node -e 'const s=require(process.argv[1]).createStore(process.env.DATA_DIR);process.exit(s.data.password?0:1)' "$APP_DIR/src/store.js"; then
  say "Пароль для входа на сайт"
  sudo -u emias DATA_DIR="$DATA_DIR" node "$APP_DIR/scripts/set-password.js" </dev/tty
fi

say "Порт"
# Порт мог быть занят другим приложением на сервере — тогда берём следующий свободный.
# При повторном запуске оставляем порт, выбранный в прошлый раз.
systemctl stop $SERVICE 2>/dev/null || true
if [ -z "${PORT_SET:-}" ] && [ -f /etc/systemd/system/$SERVICE.service ] && [ "$PORT" = 8090 ]; then
  OLD="$(sed -n 's/^Environment=PORT=//p' /etc/systemd/system/$SERVICE.service)"
  [ -n "$OLD" ] && PORT="$OLD"
fi
port_busy() { ss -Hltn "sport = :$1" | grep -q .; }
START_PORT="$PORT"
while port_busy "$PORT"; do
  PORT=$((PORT + 1))
  [ "$PORT" -gt $((START_PORT + 100)) ] && die "не нашёл свободный порт после $START_PORT"
done
[ "$PORT" != "$START_PORT" ] && warn "порт $START_PORT занят другой программой, беру $PORT"
echo "порт $PORT"

say "Служба systemd"
cat > /etc/systemd/system/$SERVICE.service <<EOF
[Unit]
Description=Окна ЕМИАС: уведомления о свободных слотах
After=network-online.target
Wants=network-online.target

[Service]
User=emias
Group=emias
WorkingDirectory=$APP_DIR
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=$PORT
Environment=DATA_DIR=$DATA_DIR
Environment=PUBLIC_URL=https://$DOMAIN
ExecStart=$(command -v node) $APP_DIR/src/server.js
Restart=always
RestartSec=5
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$DATA_DIR
UMask=0077

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now $SERVICE >/dev/null
systemctl restart $SERVICE

say "nginx для $DOMAIN"
CONF=/etc/nginx/sites-available/$SERVICE
# Если сертификат уже выпущен (повторный запуск) — certbot сам поправит конфиг ниже.
cat > "$CONF" <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name $DOMAIN;

    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_read_timeout 120s;
        client_max_body_size 64k;
    }
}
EOF
ln -sf "$CONF" /etc/nginx/sites-enabled/$SERVICE
nginx -t
systemctl reload nginx

if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  ufw allow 'Nginx Full' >/dev/null && echo "ufw: открыты порты 80 и 443"
fi

say "HTTPS (Let's Encrypt)"
DNS_IP="$(getent ahostsv4 "$DOMAIN" | awk 'NR==1{print $1}')"
if [ -z "$DNS_IP" ]; then
  warn "Домен $DOMAIN пока никуда не указывает. Создайте A-запись $DOMAIN → IP этого сервера и запустите установку ещё раз."
elif ! hostname -I | tr ' ' '\n' | grep -qx "$DNS_IP" && ! curl -s4 --max-time 5 https://api.ipify.org | grep -qx "$DNS_IP"; then
  warn "$DOMAIN указывает на $DNS_IP, а это не этот сервер. Исправьте A-запись и запустите установку ещё раз."
else
  certbot --nginx -d "$DOMAIN" --redirect --non-interactive --agree-tos --register-unsafely-without-email --keep-until-expiring \
    || warn "certbot не смог выпустить сертификат — смотрите сообщение выше"
fi

say "Проверки"
sleep 2
if systemctl is-active --quiet $SERVICE && curl -fsS "http://127.0.0.1:$PORT/manifest.webmanifest" | grep -q 'Окна ЕМИАС'; then
  echo "сервер отвечает: да"
else
  warn "служба не запустилась, последние строки журнала:"
  journalctl -u $SERVICE -n 20 --no-pager || true
fi
CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 https://emias.info/ || true)"
if [ "$CODE" = 000 ]; then warn "emias.info с этого сервера недоступен — уведомления работать не будут"; else echo "emias.info отвечает: HTTP $CODE"; fi

say "Готово: https://$DOMAIN"
cat <<EOF
Дальше на iPhone:
  1. Откройте https://$DOMAIN в Safari, войдите паролем.
  2. Поделиться → На экран «Домой». Откройте «Окна ЕМИАС» с иконки, включите уведомления, нажмите «Проверить».
  3. Нажмите «Вход в ЕМИАС» и сделайте закладку по инструкции на той странице.
Журнал работы:   journalctl -u $SERVICE -f
Сменить пароль:  sudo -u emias DATA_DIR=$DATA_DIR node $APP_DIR/scripts/set-password.js
EOF
