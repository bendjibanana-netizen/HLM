#!/usr/bin/env bash
# Updates HLM on the server and restarts the service. Configuration and searches are kept.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE=vinted-bot

die() { printf '\n\033[1;31mErreur : %s\033[0m\n' "$*" >&2; exit 1; }

cd "$APP_DIR"
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
BEFORE="$(git rev-parse --short HEAD)"

echo "Téléchargement de la dernière version ($BRANCH)…"
git fetch --quiet origin "$BRANCH"
git merge --quiet --ff-only FETCH_HEAD \
  || die "des fichiers du bot ont été modifiés sur le serveur ; annulez ces modifications (git status) puis relancez."
AFTER="$(git rev-parse --short HEAD)"

# Installs from before the service was renamed are migrated by the installer (non-interactive here).
if [ ! -f "/etc/systemd/system/$SERVICE.service" ]; then
  echo "Mise à jour de l'installation du service…"
  exec bash "$APP_DIR/deploy/install.sh"
fi

if [ "$BEFORE" = "$AFTER" ]; then
  echo "Déjà à jour ($AFTER)."
  exit 0
fi

echo "Installation des dépendances…"
npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund

echo "Redémarrage du bot…"
sudo systemctl restart "$SERVICE"
sleep 4
systemctl is-active --quiet "$SERVICE" || {
  sudo journalctl -u "$SERVICE" -n 30 --no-pager || true
  die "le bot n'a pas redémarré (voir le journal ci-dessus)."
}
echo "Mis à jour : $BEFORE → $AFTER. Le bot tourne."
