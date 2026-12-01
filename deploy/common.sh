# Shared helpers for the deploy scripts (sourced, not executed).
# shellcheck shell=bash disable=SC2034  # LOGIN_* are read by the scripts sourcing this file

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m%s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mErreur : %s\033[0m\n' "$*" >&2; exit 1; }

# Sets LOGIN_USER.
ask_login_user() {
  local name
  while true; do
    read -r -p "Identifiant de connexion au dashboard [admin] : " name
    name="${name:-admin}"
    if [[ "$name" =~ ^[A-Za-z0-9._-]{1,40}$ ]]; then
      LOGIN_USER="$name"
      return
    fi
    warn "Lettres, chiffres, point, tiret ou tiret bas uniquement (40 caractères maximum)."
  done
}

# Sets LOGIN_PASSWORD. The characters refused here would need escaping in the systemd environment file.
ask_login_password() {
  local password confirm
  while true; do
    read -r -s -p "Mot de passe (8 caractères minimum) : " password; echo
    if [ ${#password} -lt 8 ]; then warn "Trop court."; continue; fi
    case "$password" in
      *[[:space:]\"\'\\\$\`]*) warn "Évitez les espaces et les caractères \" ' \\ \$ \`"; continue ;;
    esac
    read -r -s -p "Confirmez le mot de passe : " confirm; echo
    if [ "$password" = "$confirm" ]; then
      LOGIN_PASSWORD="$password"
      return
    fi
    warn "Les deux mots de passe sont différents."
  done
}
