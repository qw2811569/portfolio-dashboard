# Podcast Cron MVP Deploy Runbook (jcv-dev VM)

per `docs/podcast/2026-05-29-mvp-cron-plan.md` v0.2.

## VM-side prerequisites

1. **App path 對齊** ── systemd unit 寫死 `/home/chenkuichen/app/portfolio-dashboard`,VM 必須有這個 path 含完整 repo

   ```bash
   ssh chenkuichen@34.80.207.76
   ls /home/chenkuichen/app/portfolio-dashboard/scripts/podcast-cron.mjs
   ```

2. **`.env.local` 必須在 VM 上**(含 `FINMIND_TOKEN` + `STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS=gcs` + `GCS_BUCKET_PRIVATE=<bucket>`):

   ```bash
   # 從本機 push 上去:
   scp .env.local chenkuichen@34.80.207.76:/home/chenkuichen/app/portfolio-dashboard/.env.local

   # 確認 storage backend 設定(否則 tracked-stocks-store 預設 Vercel,VM 上會缺 BLOB_READ_WRITE_TOKEN):
   ssh jcv-dev 'grep -c "^STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS=" /home/chenkuichen/app/portfolio-dashboard/.env.local'
   ```

3. **node 18+ 已 install** + `npm ci` 跑過(yaml package 必須有,sync script 依賴)。
   Scripts 自動讀 `.env.local`(R2 加 inline dotenv 後),CLI 跑不需要 `source` 動作。

## First-time bootstrap

### Step 1: install systemd units

```bash
ssh chenkuichen@34.80.207.76
cd /home/chenkuichen/app/portfolio-dashboard
sudo bash deploy/install-cron-systemd.sh
```

驗證:

```bash
systemctl list-timers --all jcv-podcast-snapshot.timer
# 應該看到下次 fire = Mon 16:40 / Tue–Fri 16:00 Asia/Taipei(每個交易日,2026-06-17 起)
```

### Step 2: bootstrap tracking-stocks-store

第一次跑(store 還沒這個 portfolio):

```bash
cd /home/chenkuichen/app/portfolio-dashboard
node scripts/sync-tracking-universe.mjs --update-hash
# 應該看到 mode: "write" 跟 stocks_count: 10
```

### Step 3: install nginx route(dashboard 對外可訪問)

`deploy/nginx-podcast-cron.conf` 是 **server-block 內的 location snippet**,必須 `include` 進 jcv-dev 的 server,不能放 `conf.d/`(會被 nginx 當頂層拒絕)。

```bash
sudo install -m 644 deploy/nginx-podcast-cron.conf /etc/nginx/snippets/podcast-cron-location.conf
sudo mkdir -p /var/www/podcast-dashboard
sudo chown chenkuichen:www-data /var/www/podcast-dashboard

# 把 include 行加進現有 jcv-dev server block(idempotent):
if ! sudo grep -q "podcast-cron-location.conf" /etc/nginx/sites-enabled/jcv-dev.conf; then
  sudo sed -i "/^}/i\\
    include /etc/nginx/snippets/podcast-cron-location.conf;\\
" /etc/nginx/sites-enabled/jcv-dev.conf
fi

sudo nginx -t && sudo systemctl reload nginx
```

### Step 3.5: bootstrap HTTP Basic Auth (G7 fix · 2026-05-31)

**必做** — 沒做完這步 `/podcast-cron/` 會以 401 全 reject。Spec §8.2 要求 `BRIDGE_AUTH_TOKEN`,nginx snippet 用 HTTP Basic Auth + APR1 htpasswd 實作(VM 上沒 reverse-proxy app 可走,只能 nginx-native auth)。

#### Pre-flight

`.env.local` 必須含 `BRIDGE_AUTH_TOKEN`:

```bash
ssh jcv-dev 'grep -c "^BRIDGE_AUTH_TOKEN=" /home/chenkuichen/app/portfolio-dashboard/.env.local'
# 應該是 1
```

裝 `apache2-utils` (給 `htpasswd`):

```bash
ssh jcv-dev 'sudo apt-get install -y apache2-utils'
```

#### Bootstrap (first install · 用 `-c` 建檔)

`scripts/extract-bridge-auth-token.mjs` 是 checked-in 的 token 萃取 helper(unit-tested),把它 pipe 進 `htpasswd -i` 的 stdin —— **token 不會進 argv / env / shell history**。

```bash
ssh jcv-dev '
sudo install -d -o root -g www-data -m 750 /etc/nginx/auth
cd /home/chenkuichen/app/portfolio-dashboard
node scripts/extract-bridge-auth-token.mjs .env.local | \
  sudo htpasswd -mci /etc/nginx/auth/podcast-cron.htpasswd podcast
sudo chown root:www-data /etc/nginx/auth/podcast-cron.htpasswd
sudo chmod 640 /etc/nginx/auth/podcast-cron.htpasswd
sudo cat /etc/nginx/auth/podcast-cron.htpasswd | wc -l   # 應該是 1
'
```

#### Rotation (same user · 新 password · 用 `-i` 不帶 `-c`)

`-c` 會「重建」整個檔案(會把其他 user 也清掉)。換 token 用 `-i` 而非 `-ci`:

```bash
ssh jcv-dev '
cd /home/chenkuichen/app/portfolio-dashboard
# backup first
sudo cp -a /etc/nginx/auth/podcast-cron.htpasswd \
  /etc/nginx/auth/podcast-cron.htpasswd.bak.$(date +%Y%m%d%H%M%S)
# rotate (stdin pipe · no -c)
node scripts/extract-bridge-auth-token.mjs .env.local | \
  sudo htpasswd -mi /etc/nginx/auth/podcast-cron.htpasswd podcast
'
```

#### Recovery (檔案壞了 · 從 backup 還原)

```bash
ssh jcv-dev 'sudo ls -la /etc/nginx/auth/podcast-cron.htpasswd*'
# 挑一個 .bak.<timestamp>,還原:
ssh jcv-dev '
sudo cp -a /etc/nginx/auth/podcast-cron.htpasswd.bak.<TIMESTAMP> \
  /etc/nginx/auth/podcast-cron.htpasswd
sudo chmod 640 /etc/nginx/auth/podcast-cron.htpasswd
sudo systemctl reload nginx
'
```

#### Verification (token 不進 curl argv)

`curl -u "podcast:$TOKEN"` 會把 token 寫進 `ps`(雖然短暫)。改用 netrc + stdin pipe,跑完即刪:

```bash
PODCAST_NETRC=$(mktemp)
# Codex R2 A4 fix: trap on EXIT INT TERM HUP so Ctrl-C in interactive
# shell also cleans up (interactive shells don't always fire EXIT on
# SIGINT — explicit signal traps are durable across paste-and-Ctrl-C
# workflows). Quote the path so a tempdir with spaces wouldn't break.
trap 'rm -f "$PODCAST_NETRC"' EXIT INT TERM HUP
chmod 600 "$PODCAST_NETRC"
# 從 VM .env.local pull token, 寫進本機 netrc, 不 echo
printf "machine 34.80.207.76\nlogin podcast\npassword %s\n" \
  "$(ssh jcv-dev 'cd /home/chenkuichen/app/portfolio-dashboard && node scripts/extract-bridge-auth-token.mjs .env.local')" \
  > "$PODCAST_NETRC"

# 公網 + 帶 creds (應該 200):
curl -s --netrc-file "$PODCAST_NETRC" -o /dev/null \
  -w "%{http_code}\n" http://34.80.207.76/podcast-cron/

# 公網 + 不帶 (應該 401):
curl -s -o /dev/null -w "%{http_code}\n" http://34.80.207.76/podcast-cron/

# trap 會在 EXIT/INT/TERM/HUP 自動刪 netrc
```

Mobile 用法: browser 開 `http://34.80.207.76/podcast-cron/` → 跳 prompt → 輸入 `podcast` + `<BRIDGE_AUTH_TOKEN>` → browser 記住。

#### TLS 警告 (follow-up)

目前 `http://34.80.207.76/` 沒 TLS,Basic Auth password 在 wire 上是 base64 plaintext。當下接受作為 emergency containment。**TLS 上線後務必 rotate token**。
追蹤項: [#288](https://github.com/qw2811569/portfolio-dashboard/issues/288) — jcv-dev TLS via sslip.io / Let's Encrypt + bigstock symmetry + post-TLS token rotation。

### Step 3.6: webhook auto-sync nginx snippet (G7 + G8 round 2 · C1 fix)

PR merge → webhook → 自動同步 `deploy/nginx-podcast-cron.conf` 到 `/etc/nginx/snippets/podcast-cron-location.conf`,前提是 sudoers 有 NOPASSWD entries。沒設 sudoers 時 webhook 會印 warning 但繼續(non-fatal),snippet 維持舊版,操作員可隨後補設。

#### Provision sudoers (one-time per VM)

```bash
ssh jcv-dev 'sudo tee /etc/sudoers.d/podcast-cron-deploy > /dev/null' << "EOF"
# Allow webhook user to sync deploy/nginx-podcast-cron.conf to nginx snippets
# (per deploy/sync-nginx-podcast-cron.sh).
chenkuichen ALL=(root) NOPASSWD: /usr/bin/cmp -s *
chenkuichen ALL=(root) NOPASSWD: /usr/bin/cp -a /etc/nginx/snippets/podcast-cron-location.conf *
chenkuichen ALL=(root) NOPASSWD: /usr/bin/cp -a /tmp/podcast-cron-snippet.bak.* /etc/nginx/snippets/podcast-cron-location.conf
chenkuichen ALL=(root) NOPASSWD: /usr/bin/install -m 644 /home/chenkuichen/app/portfolio-dashboard/deploy/nginx-podcast-cron.conf /etc/nginx/snippets/podcast-cron-location.conf
chenkuichen ALL=(root) NOPASSWD: /usr/sbin/nginx -t
chenkuichen ALL=(root) NOPASSWD: /bin/systemctl reload nginx
chenkuichen ALL=(root) NOPASSWD: /bin/rm -f /etc/nginx/snippets/podcast-cron-location.conf
chenkuichen ALL=(root) NOPASSWD: /bin/rm -f /tmp/podcast-cron-snippet.bak.*
EOF
ssh jcv-dev 'sudo visudo -cf /etc/sudoers.d/podcast-cron-deploy'   # validate
ssh jcv-dev 'sudo chmod 440 /etc/sudoers.d/podcast-cron-deploy'
```

#### Manual run (post-bootstrap or sanity check)

```bash
ssh jcv-dev 'cd /home/chenkuichen/app/portfolio-dashboard && bash deploy/sync-nginx-podcast-cron.sh'
# expected: "no change" (idempotent) or "installed + nginx reloaded successfully"
```

腳本特性:

- **Idempotent**: `cmp -s` 對比, source==target 就 `no-change` exit 0
- **Atomic-on-failure**: 先 backup target 到 `/tmp/podcast-cron-snippet.bak.<pid>`, install → nginx -t, 失敗就 rollback + exit 1
- **Non-fatal on permission**: 沒 NOPASSWD → log warning + exit 0,webhook 不會炸

### Step 4: manual smoke test

```bash
cd /home/chenkuichen/app/portfolio-dashboard
PODCAST_CRON_MODE=V1 node scripts/podcast-cron.mjs
# stdout JSON 看 level(L0 = 全 pass,L4 = fetcher / store 出問題)
# 4 個 artifact 寫到 docs/podcast/<today>/
# Dashboard HTML 也會自動 publish 到 /var/www/podcast-dashboard/index.html(見下)
```

#### Dashboard publish 路徑(R4/R5/R6 後新模型)

cron 本身內含 `renderDashboard()` step,publish 路徑解析順序:

1. **`opts.publishPath`**(test fixture / 程式碼明指)
2. **`PODCAST_DASHBOARD_PUBLISH_PATH` env**(systemd unit 已設 `/var/www/podcast-dashboard/index.html`)
3. **VM-default auto-detect**:若 `/var/www/podcast-dashboard/` 目錄存在 → 自動 publish 到 `/var/www/podcast-dashboard/index.html`

返回值含 `publishMode`(`'explicit' | 'env' | 'vm-default' | null`)+ `publishError`(失敗訊息或 `null`),寫入 atomic tmp+rename(R6 fix),nginx 不會讀到 half-written HTML。

**因此 manual smoke 不再需要 `cp`**:provisioned VM 上 raw `node scripts/podcast-cron.mjs` 也會自動更新 nginx 內容。

> 舊版 `ExecStartPost= cp ...` 是 legacy fallback,只在 `systemctl start` 才會 fire(raw `node` invocation 不會),為避免 confusion 已被 cron 內部 publish 取代。Unit 內仍保留作 belt-and-suspenders。

### Step 5: enable timer

```bash
sudo systemctl enable jcv-podcast-snapshot.timer
sudo systemctl start jcv-podcast-snapshot.timer
```

下一個 Mon 16:40 / Tue–Fri 16:00(每個交易日)會自動跑。

## Day-to-day operations

### 看狀態

- 瀏覽器:`https://<vm-host>/podcast-cron/`(看 view 1 下單面板 + view 2 監控)
- CLI:`journalctl -u jcv-podcast-snapshot.service -f`
- 健康檔:`cat .tmp/server-health/podcast-cron-latest.json`

### 手動重跑(同一個 run_id 內重跑才遞增 attempt_id;換分鐘重跑是新 run_id、從 a01 起)

```bash
PODCAST_CRON_MODE=V1 node scripts/podcast-cron.mjs
```

### 改 universe(加/移檔)

1. 在本機 git branch 改 `docs/podcast/tracking-universe.md`(必走 PR review,per plan §13 OPEN #3)
2. PR merge 後 webhook auto-deploy VM
3. VM 上跑 `node scripts/sync-tracking-universe.mjs --update-hash`
4. 下個 cron run 會自動讀新 universe

### 緊急停用

```bash
sudo systemctl stop jcv-podcast-snapshot.timer
sudo systemctl disable jcv-podcast-snapshot.timer
```

## Failure modes

| Level | 意義                             | Dashboard 顯示       | GH issue?                   |
| ----- | -------------------------------- | -------------------- | --------------------------- |
| L0    | 全 pass                          | 綠燈 / 可錄音        | 無                          |
| L1    | 主源 rate-limited、fallback 成功 | 黃燈 警示            | silent                      |
| L2    | 部分核心欄位缺                   | 橘燈 / 資料未過 gate | 累積,錄製日前摘要           |
| L3    | 全源掛、用上版資料               | 紅燈 / 沿用上版      | 每週 ≤ 1 則,連 2 次惡化即時 |
| L4    | 判斷層掛、只出 raw               | 深紅燈               | 立即                        |
| BLOCK | spec / universe pin fail         | 黑燈                 | 立即                        |

## Troubleshooting

- **L4 第一次跑**:check `.env.local` 有 `FINMIND_TOKEN`,test:`node -e 'console.log(process.env.FINMIND_TOKEN?.slice(0,4))'`
- **universe_version mismatch BLOCK**:`node scripts/sync-tracking-universe.mjs --verify` 看 store / markdown 哪邊 stale
- **`gh: command not found` in cron**:VM 上裝 `sudo apt install gh` 或設 `GH_BIN=/usr/local/bin/gh` env var
- **schemas/\*.json validation fail**:cron `BLOCK` exit,看 stderr 拿 ajv error,fix schema or data,re-run

## Files

- `scripts/podcast-cron.mjs` — main orchestrator
- `scripts/sync-tracking-universe.mjs` — markdown → store sync
- `scripts/render-podcast-dashboard.mjs` — HTML renderer
- `scripts/lib/*.mjs` — algos / gate / notify / fetcher / history
- `schemas/*.schema.json` — contract enforcement
- `deploy/systemd/jcv-podcast-snapshot.{timer,service}` — schedule
- `deploy/nginx-podcast-cron.conf` — dashboard route
- `docs/podcast/tracking-universe.md` — authoritative 10-stock list
