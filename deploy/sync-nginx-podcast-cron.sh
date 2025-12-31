#!/usr/bin/env bash
# sync-nginx-podcast-cron.sh
#
# Per Codex G7+G8 round 2 (finding C1): make the nginx snippet deployment
# durable instead of tribal/runbook-only state. This script is called by
# scripts/vm-deploy-webhook.mjs after build, so a normal `git push origin
# main` of `deploy/nginx-podcast-cron.conf` propagates to nginx without
# manual intervention.
#
# Idempotent: exits 0 with no-op if source == target.
# Atomic-on-failure: backs up the current target, swaps, runs `nginx -t`,
# rolls back if the test fails before reloading.
#
# Non-fatal on permission failure: if `sudo` lacks the NOPASSWD entries,
# logs a warning and exits 0 so the webhook can still finish. Operators
# see the warning and provision sudoers when ready.
#
# Sudoers contract (provision on VM with `visudo /etc/sudoers.d/podcast-cron-deploy`):
#   chenkuichen ALL=(root) NOPASSWD: /usr/bin/cmp -s *
#   chenkuichen ALL=(root) NOPASSWD: /usr/bin/cp -a /etc/nginx/snippets/podcast-cron-location.conf *
#   chenkuichen ALL=(root) NOPASSWD: /usr/bin/cp -a /tmp/podcast-cron-snippet.bak.* /etc/nginx/snippets/podcast-cron-location.conf
#   chenkuichen ALL=(root) NOPASSWD: /usr/bin/install -m 644 /home/chenkuichen/app/portfolio-dashboard/deploy/nginx-podcast-cron.conf /etc/nginx/snippets/podcast-cron-location.conf
#   chenkuichen ALL=(root) NOPASSWD: /usr/sbin/nginx -t
#   chenkuichen ALL=(root) NOPASSWD: /bin/systemctl reload nginx
#   chenkuichen ALL=(root) NOPASSWD: /bin/rm -f /etc/nginx/snippets/podcast-cron-location.conf
#   chenkuichen ALL=(root) NOPASSWD: /bin/rm -f /tmp/podcast-cron-snippet.bak.*
#
# Docs: docs/runbooks/podcast-cron-deploy.md Step 3.6.

set -uo pipefail

REPO_DIR="${REPO_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
SOURCE="${REPO_DIR}/deploy/nginx-podcast-cron.conf"
TARGET="/etc/nginx/snippets/podcast-cron-location.conf"

log() { echo "[sync-nginx-podcast-cron] $*" >&2; }

privilege_unavailable() {
  log "WARNING: complete noninteractive sudo command set unavailable; skipping nginx snippet sync"
  log "         provision /etc/sudoers.d/podcast-cron-deploy per script header"
  if [[ "${DEPLOY_NGINX_SYNC_REQUIRED:-0}" == "1" ]]; then return 1; fi
  return 0
}

if [[ ! -f "$SOURCE" ]]; then
  log "source missing ($SOURCE)"
  if [[ "${DEPLOY_NGINX_SYNC_REQUIRED:-0}" == "1" ]]; then exit 1; fi
  exit 0
fi

# Preflight the complete exact command set with `sudo -n -l`; probing only cmp
# let a later install/nginx/systemctl command discover a missing sudoers entry
# after the file side effect had started. `-l` checks policy without executing.
BACKUP="/tmp/podcast-cron-snippet.bak.$$"
sudo_preflight=(
  "/usr/bin/cmp -s $SOURCE $TARGET"
  "/usr/bin/cp -a $TARGET $BACKUP"
  "/usr/bin/cp -a $BACKUP $TARGET"
  "/usr/bin/install -m 644 $SOURCE $TARGET"
  "/usr/sbin/nginx -t"
  "/bin/systemctl reload nginx"
  "/bin/rm -f $TARGET"
  "/bin/rm -f $BACKUP"
)
for command in "${sudo_preflight[@]}"; do
  read -r -a argv <<< "$command"
  if ! sudo -n -l -- "${argv[@]}" >/dev/null 2>&1; then
    privilege_unavailable
    exit $?
  fi
done

# Idempotent skip
if [[ -f "$TARGET" ]] && sudo -n /usr/bin/cmp -s "$SOURCE" "$TARGET" 2>/dev/null; then
  log "no change"
  exit 0
fi

# Backup current target (if present) to a /tmp file so we can roll back on
# nginx -t failure. PID-suffix to allow concurrent invocations not to clobber.
if [[ -f "$TARGET" ]]; then
  if ! sudo -n /usr/bin/cp -a "$TARGET" "$BACKUP"; then
    log "ERROR: failed to back up current snippet"
    exit 1
  fi
fi

cleanup_on_fail() {
  log "rolling back due to nginx config apply failure"
  if [[ -f "$BACKUP" ]]; then
    sudo -n /usr/bin/cp -a "$BACKUP" "$TARGET" || log "ERROR: rollback failed"
    sudo -n /bin/rm -f "$BACKUP"
  else
    sudo -n /bin/rm -f "$TARGET" || log "ERROR: rollback (remove) failed"
  fi
}

# Install new conf
if ! sudo -n /usr/bin/install -m 644 "$SOURCE" "$TARGET"; then
  log "ERROR: install failed"
  sudo -n /bin/rm -f "$BACKUP"
  exit 1
fi

# Validate; roll back on failure
if ! sudo -n /usr/sbin/nginx -t 2>&1 | tail -3; then
  cleanup_on_fail
  exit 1
fi

# Apply
if ! sudo -n /bin/systemctl reload nginx; then
  log "WARNING: nginx -t passed but reload failed — config may be stale"
  cleanup_on_fail
  exit 1
fi

# Cleanup backup
sudo -n /bin/rm -f "$BACKUP"
log "installed + nginx reloaded successfully"
