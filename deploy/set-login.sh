#!/usr/bin/env bash
# Changes the dashboard identifier and password, then restarts the bot.
# Everyone currently logged in is logged out.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE=vinted-bot
ENV_FILE=/etc/vinted-bot.env
# shellcheck source=deploy/common.sh
source "$APP_DIR/deploy/common.sh"

sudo test -f "$ENV_FILE" || die "le bot n'est pas installé sur ce serveur : lancez d'abord bash $APP_DIR/deploy/install.sh"

ask_login_user
ask_login_password

sudo sed -i '/^DASHBOARD_USER=/d; /^DASHBOARD_PASSWORD=/d' "$ENV_FILE"
printf 'DASHBOARD_USER=%s\nDASHBOARD_PASSWORD="%s"\n' "$LOGIN_USER" "$LOGIN_PASSWORD" | sudo tee -a "$ENV_FILE" >/dev/null

sudo systemctl restart "$SERVICE"
sleep 3
systemctl is-active --quiet "$SERVICE" || {
  sudo journalctl -u "$SERVICE" -n 20 --no-pager || true
  die "le bot n'a pas redémarré (voir le journal ci-dessus)."
}
echo
echo "Identifiants changés (identifiant : $LOGIN_USER). Reconnectez-vous sur le dashboard."
