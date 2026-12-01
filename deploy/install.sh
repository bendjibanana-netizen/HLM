#!/usr/bin/env bash
# Installs HLM as a systemd service on a Debian/Ubuntu server (Google Cloud VM or any VPS).
# Usage: bash deploy/install.sh   (as your normal user, not root)
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE=vinted-bot
ENV_FILE=/etc/vinted-bot.env
UNIT_FILE=/etc/systemd/system/vinted-bot.service
UNIT_DESCRIPTION="HLM - Bot Vinted vers Discord"
# Versions 3.4.x installed the bot as "hlm", a name other programs may legitimately use.
LEGACY_UNIT=/etc/systemd/system/hlm.service
LEGACY_ENV=/etc/hlm.env
RUN_USER="$(id -un)"
PORT=3000
NODE_MAJOR=22
METADATA=http://metadata.google.internal/computeMetadata/v1/instance

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m%s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mErreur : %s\033[0m\n' "$*" >&2; exit 1; }
metadata() { curl -fs -m 2 -H 'Metadata-Flavor: Google' "$METADATA/$1" 2>/dev/null || true; }
node_major() { node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }

[ "$(id -u)" -ne 0 ] || die "lancez ce script avec votre utilisateur normal, sans sudo : bash $0"
command -v apt-get >/dev/null || die "ce script fonctionne sur Debian ou Ubuntu."
command -v sudo >/dev/null || die "la commande sudo est nécessaire."
command -v systemctl >/dev/null || die "systemd est nécessaire pour faire tourner le bot en continu."
[ -f "$APP_DIR/main.js" ] || die "lancez ce script depuis le dossier du bot (deploy/install.sh)."

# Never take over a service that belongs to another program.
if sudo test -f "$UNIT_FILE" && ! sudo grep -qF "Description=$UNIT_DESCRIPTION" "$UNIT_FILE"; then
  die "un autre programme utilise déjà le service $SERVICE ($UNIT_FILE). Rien n'a été modifié."
fi

if sudo test -f "$LEGACY_UNIT" && sudo grep -qF "Description=$UNIT_DESCRIPTION" "$LEGACY_UNIT"; then
  say "Migration de l'ancien service « hlm » vers « $SERVICE »"
  sudo systemctl disable --now hlm >/dev/null 2>&1 || true
  sudo rm -f "$LEGACY_UNIT"
  if sudo test -f "$LEGACY_ENV" && sudo grep -q '^HLM_AUTOSTART=' "$LEGACY_ENV" && ! sudo test -f "$ENV_FILE"; then
    sudo mv "$LEGACY_ENV" "$ENV_FILE"
  fi
  sudo systemctl daemon-reload
  echo "Le nom de service « hlm » est de nouveau libre."
fi

say "Paquets système"
missing=()
for tool in curl git; do command -v "$tool" >/dev/null || missing+=("$tool"); done
if [ ${#missing[@]} -gt 0 ]; then
  sudo apt-get update -qq
  sudo apt-get install -y -qq ca-certificates "${missing[@]}"
fi
echo "OK"

say "Node.js"
if [ "$(node_major)" -lt 18 ]; then
  echo "Installation de Node.js $NODE_MAJOR…"
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | sudo -E bash - >/dev/null
  sudo apt-get install -y -qq nodejs
fi
[ "$(node_major)" -ge 18 ] || die "l'installation de Node.js a échoué."
NODE_BIN="$(command -v node)"
echo "Node.js $(node -v)"

say "Dépendances du bot"
cd "$APP_DIR"
npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund
mkdir -p "$APP_DIR/data"

say "Import de votre configuration et de vos recherches"
import_file() {
  local src="$1" dest="$2"
  if [ ! -f "$src" ]; then
    echo "Pas de $src (rien à importer)"
  elif [ -f "$dest" ]; then
    warn "$dest existe déjà : $src n'a pas été importé"
  else
    cp "$src" "$dest"
    echo "Importé : $src → $dest"
  fi
}
import_file "$HOME/config.json" "$APP_DIR/config.json"
import_file "$HOME/searches.json" "$APP_DIR/data/searches.json"
import_file "$HOME/seen.json" "$APP_DIR/data/seen.json"

say "Accès au dashboard"
if sudo test -f "$ENV_FILE"; then
  echo "Réglages existants conservés ($ENV_FILE). Pour les changer : sudo nano $ENV_FILE"
  MODE="$(sudo grep -q '^HOST=0.0.0.0' "$ENV_FILE" && echo web || echo tunnel)"
else
  echo "Comment voulez-vous ouvrir le dashboard ?"
  echo "  1) Depuis mon navigateur avec un mot de passe : http://IP-DU-SERVEUR:$PORT"
  echo "  2) Uniquement par tunnel SSH (le plus sûr, demande l'outil gcloud sur votre PC)"
  read -r -p "Votre choix [1] : " choice
  if [ "${choice:-1}" = "2" ]; then
    MODE=tunnel
    HOST=127.0.0.1
    PASSWORD=""
  else
    MODE=web
    HOST=0.0.0.0
    while true; do
      read -r -s -p "Mot de passe du dashboard (8 caractères minimum) : " PASSWORD; echo
      if [ ${#PASSWORD} -lt 8 ]; then warn "Trop court."; continue; fi
      case "$PASSWORD" in
        *[[:space:]\"\'\\\$\`]*) warn "Évitez les espaces et les caractères \" ' \\ \$ \`"; continue ;;
      esac
      read -r -s -p "Confirmez le mot de passe : " CONFIRM; echo
      [ "$PASSWORD" = "$CONFIRM" ] && break
      warn "Les deux mots de passe sont différents."
    done
  fi
  {
    echo "HLM_NO_BROWSER=1"
    echo "HLM_AUTOSTART=1"
    echo "PORT=$PORT"
    echo "HOST=$HOST"
    if [ -n "$PASSWORD" ]; then echo "DASHBOARD_PASSWORD=\"$PASSWORD\""; fi
  } | sudo tee "$ENV_FILE" >/dev/null
  sudo chmod 600 "$ENV_FILE"
  sudo chown root:root "$ENV_FILE"
fi

say "Service système (démarrage automatique, redémarrage en cas de plantage)"
sudo tee "$UNIT_FILE" >/dev/null <<EOF
[Unit]
Description=$UNIT_DESCRIPTION
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$RUN_USER
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=$NODE_BIN main.js
Restart=always
RestartSec=10
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable "$SERVICE" >/dev/null 2>&1
sudo systemctl restart "$SERVICE"
sleep 5
if ! systemctl is-active --quiet "$SERVICE"; then
  sudo journalctl -u "$SERVICE" -n 30 --no-pager || true
  die "le service n'a pas démarré (voir le journal ci-dessus)."
fi
echo "Le bot tourne."

NAME="$(metadata name)"
ZONE="$(metadata zone)"; ZONE="${ZONE##*/}"
IP="$(metadata network-interfaces/0/access-configs/0/external-ip)"

say "Terminé"
if [ "$MODE" = "web" ]; then
  echo "Dashboard : http://${IP:-IP-DU-SERVEUR}:$PORT  (n'importe quel nom d'utilisateur + votre mot de passe)"
  echo
  echo "Il faut ouvrir le port $PORT une seule fois. Dans Google Cloud Shell (icône >_ en haut de la console) :"
  echo "  gcloud compute firewall-rules create hlm-dashboard --allow=tcp:$PORT --target-tags=hlm --description=\"Dashboard HLM\""
  echo "  gcloud compute instances add-tags ${NAME:-NOM-DU-SERVEUR} --tags=hlm --zone=${ZONE:-ZONE-DU-SERVEUR}"
  echo "Pour n'autoriser que votre connexion, ajoutez à la première commande : --source-ranges=VOTRE_IP/32"
else
  echo "Sur votre PC (avec l'outil gcloud installé) :"
  echo "  gcloud compute ssh ${NAME:-NOM-DU-SERVEUR} --zone=${ZONE:-ZONE-DU-SERVEUR} -- -L $PORT:localhost:$PORT"
  echo "puis ouvrez http://localhost:$PORT tant que cette fenêtre reste ouverte."
fi
echo
echo "Journal en direct : sudo journalctl -u $SERVICE -f"
echo "Mettre à jour     : bash $APP_DIR/deploy/update.sh"
echo "Arrêter / relancer: sudo systemctl stop $SERVICE   /   sudo systemctl restart $SERVICE"
echo
warn "Pensez à arrêter le bot sur votre PC : deux bots actifs enverraient chaque annonce en double."
if [ -n "$ZONE" ] && [[ "$ZONE" != europe-* ]]; then
  warn "Votre serveur est hors d'Europe ($ZONE). Si le journal affiche « Accès refusé par Vinted »,"
  warn "recréez le serveur dans une région européenne (par exemple europe-west9, Paris)."
fi
