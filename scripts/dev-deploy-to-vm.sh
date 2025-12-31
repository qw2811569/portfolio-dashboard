#!/usr/bin/env bash
# Dev SOP: direct SSH deploy to jcv-dev VM (skip GitHub CI/CD chain)
#
# Usage:
#   bash scripts/dev-deploy-to-vm.sh                # deploy current main
#   bash scripts/dev-deploy-to-vm.sh <branch>       # deploy specific branch
#
# Why this exists:
#   GitHub webhook auto-deploy is the production-ready path. For dev iteration
#   we skip the webhook + CI chain and SSH the VM directly. Re-enable webhook
#   auto-deploy when stabilizing for production (docs/runbooks/gcp-project-migration-sop.md
#   Phase 4).
#
# Env overrides:
#   VM_HOST        ssh user@ip (default chenkuichen@34.80.207.76)
#   SSH_KEY        ssh private key (default ~/.ssh/google_compute_engine)
#   REMOTE_REPO    repo dir on VM (default /home/chenkuichen/app/portfolio-dashboard)

set -euo pipefail

VM="${VM_HOST:-chenkuichen@34.80.207.76}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/google_compute_engine}"
REMOTE_REPO="${REMOTE_REPO:-/home/chenkuichen/app/portfolio-dashboard}"
BRANCH="${1:-main}"

echo "=== dev deploy ==="
echo "VM: $VM"
echo "Branch: $BRANCH"
echo "Repo: $REMOTE_REPO"

ssh -i "$SSH_KEY" -o IdentitiesOnly=yes "$VM" "
set -euo pipefail
cd $REMOTE_REPO
echo '--- pre-deploy SHA ---'
git rev-parse HEAD
echo '--- stash + pull ---'
git stash push -u -m 'dev-deploy-stash-$(date +%s)' 2>&1 | tail -1 || true
git fetch origin
git checkout '$BRANCH'
git pull --ff-only origin '$BRANCH'
echo '--- new SHA ---'
git rev-parse HEAD
echo '--- npm ci ---'
npm ci --no-audit --no-fund 2>&1 | tail -3
echo '--- npm run build ---'
npm run build 2>&1 | tail -5
echo '--- atomic deploy ---'
bash scripts/vm-atomic-deploy.sh dist /var/www/app 2>&1 | tail -5
echo '--- pm2 reload ---'
pm2 startOrReload deploy/pm2-ecosystem.config.cjs --only jcv-api,agent-bridge --update-env 2>&1 | tail -5
pm2 save 2>&1 | tail -1
echo '--- healthz ---'
sleep 2
curl -sS --max-time 5 http://127.0.0.1:3000/healthz | head -3
"

echo "=== dev deploy DONE ==="
