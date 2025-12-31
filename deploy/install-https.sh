#!/usr/bin/env bash
set -Eeuo pipefail

# Fresh TLS installer for jcv-dev. This script intentionally does not rotate
# credentials. It preserves the active HTTP site's route/auth boundaries while
# adding a rollback-safe HTTPS cutover.
umask 077

DOMAIN="${DOMAIN:-34-80-207-76.sslip.io}"
EXPECTED_DOMAIN="34-80-207-76.sslip.io"
CANONICAL_IP="${CANONICAL_IP:-34.80.207.76}"
SITE_NAME="${SITE_NAME:-jcv-dev-https}"
ACME_ROOT="${ACME_ROOT:-/var/www/letsencrypt}"
NGINX_SITE_AVAILABLE="${NGINX_SITE_AVAILABLE:-/etc/nginx/sites-available/${SITE_NAME}.conf}"
# Replace the live jcv-dev entry instead of adding a second port-80 default site.
NGINX_SITE_ENABLED="${NGINX_SITE_ENABLED:-/etc/nginx/sites-enabled/jcv-dev.conf}"
LEGACY_HTTPS_SITE_ENABLED="${LEGACY_HTTPS_SITE_ENABLED:-/etc/nginx/sites-enabled/${SITE_NAME}.conf}"
DEFAULT_SITE_ENABLED="${DEFAULT_SITE_ENABLED:-/etc/nginx/sites-enabled/default}"
CONFIG_SOURCE="${CONFIG_SOURCE:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/nginx-jcv-https.conf}"
AUTH_CONFIG_SOURCE="${AUTH_CONFIG_SOURCE:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/nginx-jcv-dashboard-basic-auth.conf}"
AUTH_CONFIG_TARGET="${AUTH_CONFIG_TARGET:-/etc/nginx/snippets/jcv-dashboard-basic-auth.conf}"
API_AUTH_CONFIG_TARGET="${API_AUTH_CONFIG_TARGET:-/etc/nginx/snippets/jcv-api-auth-secret.conf}"
PODCAST_CRON_CONFIG_TARGET="${PODCAST_CRON_CONFIG_TARGET:-/etc/nginx/snippets/podcast-cron-location.conf}"
APP_ENV_FILE="${APP_ENV_FILE:-/home/chenkuichen/app/portfolio-dashboard/.env.local}"
APP_USER="${APP_USER:-chenkuichen}"
APP_HOME="${APP_HOME:-/home/chenkuichen}"
PM2_BIN="${PM2_BIN:-/home/chenkuichen/.npm-global/bin/pm2}"
PM2_HOME="${PM2_HOME:-/home/chenkuichen/.pm2}"
BACKUP_ROOT="${BACKUP_ROOT:-/var/backups/jcv-https}"
GCP_PROJECT="${GCP_PROJECT:-jcv-dev-joyce-20260605}"
GCP_NETWORK="${GCP_NETWORK:-default}"
ENABLE_GCLOUD_FIREWALL="${ENABLE_GCLOUD_FIREWALL:-1}"
VERIFY_NETRC_FILE="${VERIFY_NETRC_FILE:-/root/.config/jcv/https-verify.netrc}"
VERIFY_API_PATH="${VERIFY_API_PATH:-/api/session/bootstrap}"

BACKUP_DIR=""
VERIFY_TMP_DIR=""
ACTIVE_LINK_TMP=""
APP_ENV_TMP=""
APP_ENV_APPLIED=0
TRANSACTION_STARTED=0
TRANSACTION_COMMITTED=0

BACKUP_KEYS=(
  nginx-site-available
  nginx-site-enabled
  legacy-https-site-enabled
  default-site-enabled
  dashboard-auth-snippet
  api-auth-snippet
  podcast-cron-snippet
  app-env
)
BACKUP_PATHS=(
  "$NGINX_SITE_AVAILABLE"
  "$NGINX_SITE_ENABLED"
  "$LEGACY_HTTPS_SITE_ENABLED"
  "$DEFAULT_SITE_ENABLED"
  "$AUTH_CONFIG_TARGET"
  "$API_AUTH_CONFIG_TARGET"
  "$PODCAST_CRON_CONFIG_TARGET"
  "$APP_ENV_FILE"
)

log() {
  printf '[install-https] %s\n' "$*"
}

die() {
  printf '[install-https] ERROR: %s\n' "$*" >&2
  return 1
}

require_root() {
  if [[ "$(id -u)" -ne 0 ]]; then
    die "run with sudo on the jcv-dev VM"
  fi
}

ensure_domain_matches_config() {
  if [[ "$DOMAIN" != "$EXPECTED_DOMAIN" ]]; then
    die "DOMAIN=$DOMAIN does not match deploy/nginx-jcv-https.conf server_name $EXPECTED_DOMAIN"
  fi
}

require_file() {
  local path="$1"
  local label="$2"
  [[ -f "$path" && ! -L "$path" ]] || die "$label must be a regular file: $path"
}

require_verify_netrc() {
  require_file "$VERIFY_NETRC_FILE" "VERIFY_NETRC_FILE"
  [[ "$(stat -c '%a' "$VERIFY_NETRC_FILE")" == "600" ]] ||
    die "VERIFY_NETRC_FILE must have mode 600: $VERIFY_NETRC_FILE"
  [[ "$(stat -c '%u' "$VERIFY_NETRC_FILE")" == "0" ]] ||
    die "VERIFY_NETRC_FILE must be owned by root: $VERIFY_NETRC_FILE"
}

preflight() {
  require_file "$CONFIG_SOURCE" "HTTPS nginx config"
  require_file "$AUTH_CONFIG_SOURCE" "dashboard auth config"
  require_file "$API_AUTH_CONFIG_TARGET" "live API auth-secret snippet"
  require_file "$PODCAST_CRON_CONFIG_TARGET" "live podcast-cron snippet"
  require_file "$APP_ENV_FILE" "application env file"
  require_verify_netrc
  [[ -x "$PM2_BIN" ]] || die "PM2_BIN is not executable: $PM2_BIN"
  command -v runuser >/dev/null 2>&1 || die "runuser is required to reload jcv-api as $APP_USER"
}

reload_nginx() {
  systemctl reload nginx
  sleep 2
}

install_packages() {
  log "installing nginx, certbot nginx plugin, curl"
  apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get install -y nginx certbot python3-certbot-nginx curl ca-certificates
}

ensure_firewall_rule() {
  if [[ "$ENABLE_GCLOUD_FIREWALL" != "1" ]]; then
    log "skipping gcloud firewall rule because ENABLE_GCLOUD_FIREWALL=$ENABLE_GCLOUD_FIREWALL"
    return
  fi

  if ! command -v gcloud >/dev/null 2>&1; then
    log "gcloud is not installed; project admin must ensure allow-https before continuing"
    die "cannot verify or create allow-https without gcloud (or set ENABLE_GCLOUD_FIREWALL=0 after admin verification)"
  fi

  if gcloud compute firewall-rules describe allow-https --project "$GCP_PROJECT" >/dev/null 2>&1; then
    log "firewall rule allow-https already exists in project $GCP_PROJECT"
    return
  fi

  log "creating firewall rule allow-https in project $GCP_PROJECT"
  gcloud compute firewall-rules create allow-https \
    --project "$GCP_PROJECT" \
    --network "$GCP_NETWORK" \
    --allow tcp:443 \
    --source-ranges 0.0.0.0/0 \
    --description "Allow HTTPS traffic to jcv-dev nginx"
}

backup_state() {
  local timestamp
  timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
  BACKUP_DIR="${BACKUP_ROOT}/${timestamp}-$$"
  install -d -m 0700 "$BACKUP_ROOT" "$BACKUP_DIR"

  local index key path
  for index in "${!BACKUP_PATHS[@]}"; do
    key="${BACKUP_KEYS[$index]}"
    path="${BACKUP_PATHS[$index]}"
    if [[ -d "$path" && ! -L "$path" ]]; then
      die "refusing to replace unexpected directory: $path"
    fi
    if [[ -e "$path" || -L "$path" ]]; then
      cp -a -- "$path" "${BACKUP_DIR}/${key}"
      printf 'present\n' > "${BACKUP_DIR}/${key}.state"
    else
      printf 'absent\n' > "${BACKUP_DIR}/${key}.state"
    fi
    printf '%s\t%s\n' "$key" "$path" >> "${BACKUP_DIR}/manifest.tsv"
  done
  chmod -R go-rwx "$BACKUP_DIR"
  TRANSACTION_STARTED=1
  log "saved root-only rollback state in $BACKUP_DIR"
}

restore_state() {
  local index key path state
  log "restoring nginx config, env, and symlink state from $BACKUP_DIR"
  for index in "${!BACKUP_PATHS[@]}"; do
    key="${BACKUP_KEYS[$index]}"
    path="${BACKUP_PATHS[$index]}"
    state="$(<"${BACKUP_DIR}/${key}.state")"
    rm -f -- "$path"
    if [[ "$state" == "present" ]]; then
      cp -a -- "${BACKUP_DIR}/${key}" "$path"
    fi
  done

  local nginx_restored=0
  local api_restored=0
  if nginx -t && reload_nginx; then
    nginx_restored=1
  fi
  if [[ "$APP_ENV_APPLIED" != "1" ]] || reload_api; then
    api_restored=1
  fi

  if [[ "$nginx_restored" == "1" && "$api_restored" == "1" ]]; then
    log "rollback restored the previous active nginx site"
    return 0
  fi

  log "automatic rollback files were restored but an nginx/API reload failed; inspect $BACKUP_DIR"
  return 1
}

cleanup_temporary_files() {
  [[ -z "$ACTIVE_LINK_TMP" ]] || rm -f -- "$ACTIVE_LINK_TMP"
  [[ -z "$APP_ENV_TMP" ]] || rm -f -- "$APP_ENV_TMP"
  if [[ -n "$VERIFY_TMP_DIR" && -d "$VERIFY_TMP_DIR" ]]; then
    rm -f -- "$VERIFY_TMP_DIR"/*.headers "$VERIFY_TMP_DIR"/*.out "$VERIFY_TMP_DIR"/*.html
    rmdir -- "$VERIFY_TMP_DIR"
  fi
}

reload_api() {
  runuser -u "$APP_USER" -- \
    env HOME="$APP_HOME" PM2_HOME="$PM2_HOME" \
    "$PM2_BIN" reload jcv-api --update-env
}

configure_app_for_https() {
  log "atomically enabling secure cookies and the canonical public origin"
  APP_ENV_TMP="$(mktemp "$(dirname "$APP_ENV_FILE")/.$(basename "$APP_ENV_FILE").phase3.XXXXXX")"
  awk -v origin="https://${DOMAIN}" '
    BEGIN { cookie_seen = 0; origin_seen = 0 }
    /^(export[[:space:]]+)?JCV_COOKIE_SECURE=/ {
      if (!cookie_seen) print "JCV_COOKIE_SECURE=1"
      cookie_seen = 1
      next
    }
    /^(export[[:space:]]+)?JCV_PUBLIC_ORIGIN=/ {
      if (!origin_seen) print "JCV_PUBLIC_ORIGIN=" origin
      origin_seen = 1
      next
    }
    { print }
    END {
      if (!cookie_seen) print "JCV_COOKIE_SECURE=1"
      if (!origin_seen) print "JCV_PUBLIC_ORIGIN=" origin
    }
  ' "$APP_ENV_FILE" > "$APP_ENV_TMP"
  chown --reference="$APP_ENV_FILE" "$APP_ENV_TMP"
  chmod --reference="$APP_ENV_FILE" "$APP_ENV_TMP"
  mv -Tf -- "$APP_ENV_TMP" "$APP_ENV_FILE"
  APP_ENV_TMP=""
  APP_ENV_APPLIED=1
  reload_api
}

rollback_on_failure() {
  local status="$1"
  trap - ERR INT TERM
  set +e
  cleanup_temporary_files
  if [[ "$TRANSACTION_STARTED" == "1" && "$TRANSACTION_COMMITTED" != "1" ]]; then
    restore_state || true
  fi
  exit "$status"
}

trap 'rollback_on_failure $?' ERR
trap 'rollback_on_failure 130' INT
trap 'rollback_on_failure 143' TERM

activate_only_site() {
  install -d -m 0755 "$(dirname "$NGINX_SITE_ENABLED")"
  ACTIVE_LINK_TMP="${NGINX_SITE_ENABLED}.phase3.$$"
  rm -f -- "$ACTIVE_LINK_TMP"
  ln -s "$NGINX_SITE_AVAILABLE" "$ACTIVE_LINK_TMP"
  mv -Tf -- "$ACTIVE_LINK_TMP" "$NGINX_SITE_ENABLED"
  ACTIVE_LINK_TMP=""

  if [[ "$LEGACY_HTTPS_SITE_ENABLED" != "$NGINX_SITE_ENABLED" ]]; then
    rm -f -- "$LEGACY_HTTPS_SITE_ENABLED"
  fi
  rm -f -- "$DEFAULT_SITE_ENABLED"
}

install_http_challenge_site() {
  log "installing temporary ACME-only HTTP challenge site"
  install -d -m 0755 "$ACME_ROOT" "$(dirname "$NGINX_SITE_AVAILABLE")"

  local config_tmp="${NGINX_SITE_AVAILABLE}.phase3.$$"
  cat > "$config_tmp" <<NGINX
server {
  listen 80 default_server;
  listen [::]:80 default_server;
  server_name ${DOMAIN} ${CANONICAL_IP} _;

  location ^~ /.well-known/acme-challenge/ {
    root ${ACME_ROOT};
    default_type "text/plain";
  }

  location / {
    return 404;
  }
}
NGINX
  chmod 0644 "$config_tmp"
  mv -Tf -- "$config_tmp" "$NGINX_SITE_AVAILABLE"
  activate_only_site
  nginx -t
  reload_nginx
}

issue_certificate() {
  log "requesting Let's Encrypt certificate for $DOMAIN"
  local certbot_args=(
    certonly
    --nginx
    --domain "$DOMAIN"
    --non-interactive
    --agree-tos
    --keep-until-expiring
  )

  if [[ -n "${CERTBOT_EMAIL:-}" ]]; then
    certbot_args+=(--email "$CERTBOT_EMAIL")
  else
    certbot_args+=(--register-unsafely-without-email)
  fi

  certbot "${certbot_args[@]}"
}

install_https_site() {
  log "installing final HTTPS nginx config from $CONFIG_SOURCE"
  install -D -m 0644 "$AUTH_CONFIG_SOURCE" "$AUTH_CONFIG_TARGET"

  local config_tmp="${NGINX_SITE_AVAILABLE}.phase3.$$"
  install -m 0644 "$CONFIG_SOURCE" "$config_tmp"
  mv -Tf -- "$config_tmp" "$NGINX_SITE_AVAILABLE"
  activate_only_site
  nginx -t
  reload_nginx
}

verify_redirect() {
  local url="$1"
  local label="$2"
  local headers_file="${VERIFY_TMP_DIR}/${label}.headers"
  local status
  status="$(curl -sS --retry 5 --retry-delay 2 -D "$headers_file" -o /dev/null -w '%{http_code}' "$url")"
  [[ "$status" == "308" ]] || die "$url returned $status; expected 308"
  grep -Fqi "Location: https://${DOMAIN}/" "$headers_file" ||
    die "$url did not redirect to canonical HTTPS"
}

verify_https() {
  local root_url="https://${DOMAIN}/"
  VERIFY_TMP_DIR="$(mktemp -d /tmp/jcv-https-verify.XXXXXX)"
  chmod 0700 "$VERIFY_TMP_DIR"

  verify_redirect "http://${CANONICAL_IP}/" "http-ip"
  verify_redirect "http://${DOMAIN}/" "http-domain"

  log "verifying unauthenticated root returns the dashboard Basic challenge"
  local unauth_status
  unauth_status="$(curl -sS --retry 5 --retry-delay 2 -o "${VERIFY_TMP_DIR}/unauth-root.out" -w '%{http_code}' "$root_url")"
  [[ "$unauth_status" == "401" ]] || die "$root_url returned $unauth_status without credentials; expected 401"

  log "verifying authorized root with root-owned mode-600 netrc"
  curl -fsS --retry 5 --retry-delay 2 \
    --netrc --netrc-file "$VERIFY_NETRC_FILE" \
    -o "${VERIFY_TMP_DIR}/authorized-root.html" \
    "$root_url"

  if [[ -n "$VERIFY_API_PATH" ]]; then
    log "verifying authorized bootstrap at https://${DOMAIN}${VERIFY_API_PATH}"
    curl -fsS --retry 5 --retry-delay 2 \
      --netrc --netrc-file "$VERIFY_NETRC_FILE" \
      --request POST \
      --dump-header "${VERIFY_TMP_DIR}/bootstrap.headers" \
      -o "${VERIFY_TMP_DIR}/bootstrap.out" \
      "https://${DOMAIN}${VERIFY_API_PATH}"
    grep -Fqi 'Set-Cookie: pf_auth_claim=' "${VERIFY_TMP_DIR}/bootstrap.headers" ||
      die "authorized bootstrap did not set pf_auth_claim"
    grep -Eqi '^Set-Cookie:.*;[[:space:]]*Secure([;[:space:]]|$)' "${VERIFY_TMP_DIR}/bootstrap.headers" ||
      die "authorized bootstrap cookie is missing Secure"
  fi
}

main() {
  require_root
  ensure_domain_matches_config
  preflight
  install_packages
  ensure_firewall_rule
  backup_state
  install_http_challenge_site
  issue_certificate
  configure_app_for_https
  install_https_site
  verify_https
  TRANSACTION_COMMITTED=1
  cleanup_temporary_files
  log "done: https://${DOMAIN}/ (rollback backup: $BACKUP_DIR)"
}

main "$@"
