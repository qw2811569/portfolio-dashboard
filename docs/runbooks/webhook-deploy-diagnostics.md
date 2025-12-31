# Runbook · Webhook auto-deploy diagnostics

**Status**：🟢 active
**Updated**：2026-06-08（path swap done · canonical 已 align）
**Use case**：webhook 沒 trigger auto-deploy 時的三層診斷 · 來自 2026-06-08 「2 天無 deploy」實事件 (Claude+Qwen pair fix · per `project_webhook_secret_rotation_2026-06-08`)。

**Canonical (2026-06-08 後)**：

- GitHub URL: `http://34.80.207.76/github/webhook`
- nginx location: `/github/webhook` → `proxy_pass http://127.0.0.1:3010/github/webhook`
- 廢棄 path `/deploy/github-webhook` 不再 routable (nginx fall through SPA · POST 回 405)

## Symptom

- `npm run pr:merge` 完 + main 已 fast-forward · 但 VM `/healthz` gitCommit 仍舊
- 用戶 dashboard 看不到新 PR 的 frontend changes
- 沒明顯 error · `pm2 list` 顯示 `jcv-deploy-webhook` online uptime > 1 天

## 三層失誤 (按優先順序診斷)

### Layer 1 · GitHub webhook URL outdated

**Symptom**：`gh api repos/<owner>/<repo>/hooks/<hook_id>/deliveries` 最近 deliveries 全 `502 connection_error`

**檢查**：

```bash
gh api repos/qw2811569/portfolio-dashboard/hooks --jq '.[0] | {id, active, url: .config.url, last_response}'
```

期望 url 含當前 active VM IP (per `[[project_jcv_dev_ip_migration_2026_06_06]]` · 現 `http://34.80.207.76`)。

**修法 (PATCH gotcha · 2026-06-08 用實例證實)**：

```bash
# ⚠️ MUST include secret · config object 是 REPLACE 不是 merge
# 漏 secret = GitHub 端 secret 被清掉 = 之後 ping 401 "Invalid HTTP Response"
SECRET=$(ssh ... "grep '^GITHUB_WEBHOOK_SECRET=' /home/chenkuichen/app/portfolio-dashboard/.env.local | cut -d= -f2-")

gh api -X PATCH repos/<owner>/<repo>/hooks/<hook_id> --input - <<JSON
{
  "config": {
    "url": "http://34.80.207.76/github/webhook",
    "content_type": "json",
    "secret": "$SECRET",
    "insecure_ssl": "0"
  },
  "active": true
}
JSON

unset SECRET
```

### Layer 2 · nginx path mismatch

**Symptom**：URL 修對後 deliveries 從 502 → 405「Method Not Allowed」

**Root cause**：GitHub POST 到 nginx 後 · path 沒對應 location block → fall through SPA `try_files` → 對 POST 回 405

**檢查**：

```bash
ssh ... sudo grep -E "github/webhook|deploy" /etc/nginx/sites-enabled/jcv-dev.conf
```

確認哪個 path 真有 location block · GitHub config 必對齊。

**修法 (canonical · 已完成 2026-06-08)**：

```bash
# In-place sed swap (backup 必須移出 sites-enabled · 否則 nginx 載入重複 default_server)
ssh ... <<'REMOTE'
sudo cp /etc/nginx/sites-enabled/jcv-dev.conf ~/jcv-dev.conf.bak-$(date +%s)
sudo sed -i.tmp 's|location /deploy/github-webhook|location /github/webhook|' /etc/nginx/sites-enabled/jcv-dev.conf
sudo rm -f /etc/nginx/sites-enabled/jcv-dev.conf.tmp
sudo nginx -t && sudo systemctl reload nginx
REMOTE
```

⚠️ **backup 不可留 `sites-enabled/` 下**：nginx glob 載入會撞 `duplicate default server for 0.0.0.0:80`。改放 `~/` 或 `sites-available/`。

### Layer 3 · webhook secret value mismatch

**Symptom**：URL/path 對齊後 GitHub ping → 401 `Invalid HTTP Response`

**檢查 webhook listener 端**：

```bash
ssh ... 'cd /home/chenkuichen/app/portfolio-dashboard
# 不 print value · 只看是否存在
grep -cE "^GITHUB_WEBHOOK_SECRET=" .env.local
# 看 secret 是否載入 (200 = 載入但缺 sig · 503 = 未配置)
curl -sS -X POST http://127.0.0.1:3010/github/webhook -d "{}" -H "Content-Type: application/json"'
```

如果回「missing signature」(401) 表示 secret 載入但 GitHub sig 不對。
如果回「webhook secret not configured」(503) 表示 .env.local 沒 secret · pm2 reload --update-env 重載 env。

**修法 (rotation · 雙邊)**：

⚠️ 需用戶顯式授權 (per `[[feedback_secret_rotation_deferred]]` 預設不 rotate)

```bash
# Generate 新 64-hex (32 bytes)
NEW_SECRET=$(openssl rand -hex 32)

# 1. Update GitHub (via stdin · heredoc 變數展開 · 不 echo)
gh api -X PATCH repos/<owner>/<repo>/hooks/<hook_id> --input - <<JSON
{"config": {"secret": "$NEW_SECRET", "url": "...", "content_type": "json"}, "active": true}
JSON

# 2. Update VM .env.local + reload pm2 (secret 走 ssh stdin · 不在 args)
ssh ... "bash -s '$NEW_SECRET'" <<'REMOTE'
NEW=$1
cd /home/chenkuichen/app/portfolio-dashboard
cp .env.local .env.local.bak-$(date +%s)
sed -i.tmp "s|^GITHUB_WEBHOOK_SECRET=.*|GITHUB_WEBHOOK_SECRET=${NEW}|" .env.local
rm .env.local.tmp
pm2 reload jcv-deploy-webhook --update-env
REMOTE

unset NEW_SECRET

# 3. Verify · GitHub ping 應 200
gh api -X POST repos/<owner>/<repo>/hooks/<hook_id>/pings
sleep 4
gh api repos/<owner>/<repo>/hooks/<hook_id>/deliveries --jq '.[0] | {status, status_code, event}'
```

## Manual deploy fallback (webhook 仍掛時)

如果三層都修 / 等 Codex 回來 · manual deploy 步驟：

```bash
ssh -i ~/.ssh/google_compute_engine -o IdentitiesOnly=yes chenkuichen@34.80.207.76 'bash -s' <<'REMOTE'
set -euo pipefail
cd /home/chenkuichen/app/portfolio-dashboard

# Backend (API)
git pull origin main --ff-only
npm ci
npm run build
pm2 reload jcv-api --update-env

# Frontend SPA (atomic release pattern)
sudo bash scripts/vm-atomic-deploy.sh /home/chenkuichen/app/portfolio-dashboard/dist /var/www/app

# Optional: install new systemd timers (if any added)
sudo bash deploy/install-cron-systemd.sh

# Verify
curl -sS http://127.0.0.1:3000/healthz | jq -r .gitCommit
readlink /var/www/app/current
REMOTE
```

注意 atomic SPA deploy 跟 API reload 是兩件事 (per Codex regen #7 `[[project_jcv_dev_canonical_path]]`)：

- **API**: pm2 jcv-api cwd `/home/chenkuichen/app/portfolio-dashboard/`
- **Frontend SPA**: nginx serves `/var/www/app/current/dist/` (atomic symlink swap)

只跑 `npm run build + pm2 reload` 會更新 API · **不會更新 frontend nginx**。

## Silent fail detection · LIVE (PR η #386)

`scripts/server-health-report.mjs` 已加 `checkWebhookDeployFreshness()`：

- 比對 `/healthz` gitCommit vs `gh api repos/.../git/refs/heads/main` sha
- sameCommit short-circuit → info (避免 7-day quiet false-positive)
- 不同 commit + main commit 時間 > 12h → P1 stale alert
- 4-12h → warning
- 透過既有 daily 02:00 TPE `jcv-server-health.timer` 執行
- exponential backoff retry [15s, 30s, 60s] 對抗 GitHub API transient

## Relations

- [[project_jcv_dev_ip_migration_2026_06_06]] · IP 搬遷紀錄 (但 nginx path 未同步)
- [[project_jcv_dev_vm_canonical_path]] · PM2 cwd 跟 SPA serve 路徑
- [[project_webhook_secret_rotation_2026-06-08]] · 今日修復細節
- [[feedback_secret_rotation_deferred]] · 預設不 rotate · user explicit 才可
- [[feedback_vm_upload_is_codex_job]] · VM ops Codex 主辦 · Codex quota out 時 Claude 代執行 (per 用戶顯式授權)
