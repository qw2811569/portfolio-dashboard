# PD 正式網站與 API 部署指南（mac-mini 單一正式版）

最後更新：2026-12-09
適用票號：PD-1、PD-4（對應既有 3002 Runbook：[local-preview-3002.md](docs/runbooks/local-preview-3002.md)）

## 1. 概述與正式架構定位

- **唯一正式主機**：`mac-mini`
  - 正式執行根目錄：`/Volumes/JCV-Projects/runtime/portfolio-dashboard/`
  - 不可變 release 目錄：`/Volumes/JCV-Projects/runtime/portfolio-dashboard/releases/<sha>/`
  - 固定 Node 工具鏈建議路徑：`/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1`
  - 開發 repo：`/Volumes/JCV-Projects/app/portfolio-dashboard/`（MacBook 為開發機；舊 GCP VM `jcv-dev`、`jcv-code-dev` 與 `34.80.207.76` 已停機，本文件不涉及任何 VM 部署）。
- **本輪收斂範圍**：
  - `com.portfolio.local-server`（埠 `3002` 靜態前端）：從開發 clone 複本 `host-tools/96b7ddec-copy`（`npx serve` + 現場 build + `~/.nvm`）改為不可變 release 內的 `scripts/local-preview-server.mjs`，直接由 launchd 前景常駐。
  - `local.jcv.pd-api`（正式 API）：從 `releases/e8b734d55b7c5a647c1872241b8388e29048753c/api-release`（綁死 `~/.nvm`）改為同一不可變 release 目錄 `/Volumes/JCV-Projects/runtime/portfolio-dashboard/releases/<sha>/` 與固定 Node 路徑。
  - `com.jcv.intraday.watch-2344.plist`：已失效且指向舊內碟路徑，隨本切換窗口一併移除。
- **不在本票範圍（HA 換版前唯讀確認即可）**：
  - `com.jiucai.mac-disk-watch`：已交由 ops 巡檢票處理，本文件不動。
  - `local.jcv.pd-lan-login`（`/usr/sbin/httpd`）：換版前建議 HA 先唯讀確認 `httpd.conf` 代理目標埠與靜態／API 路由（不讀取或印出任何密碼或 secret），本票不修改其排程。

---

## 2. 線上版 `e8b734d5` 與 `main` 差異核對結論

本機已直接以 git 歷史與 mac-mini 脫敏副本完成逐檔比對，**結論：不需要從 `e8b734d5` 回補程式碼到 `main`**。

1. **Git 祖先關係**：
   - `e8b734d55b7c5a647c1872241b8388e29048753c`（2026-12-04，PR #1850）已是 `origin/main`（`808876fee8b0cb1848a31121c23ea59a9d1f58ab`，2026-12-07，PR #1858）的直接祖先。
   - `git rev-list --left-right --count e8b734d5...HEAD` 結果為 `0 6`（0 筆只在 `e8b734d5`；6 筆只在 `main`）。
   - `host-tools-96b7ddec-copy`（`96b7ddecef006e700ed45da3534782f277695368`，PR #1256）與 `pd-release-b556b2b41`（`b556b2b419e358b47d6487b4aa9479d0278f6271`，PR #1847）亦皆為 `main` 祖先。
2. **正式脫敏副本 620 檔逐檔核對**：
   - 核對 `pd-api-release-e8b734d5/api-release` 全數 620 支檔案與 `git show e8b734d5:<path>`：
     - 僅存在於副本、不在 git `e8b734d5` 的檔案：**0 支**。
     - 內容與 git `e8b734d5` 完全一致：**503 支**。
     - 僅因脫敏產生 `<REDACTED>` 標記差異：**117 支**。
     - 非脫敏之實質程式碼差異：**0 支**。
3. **審查報告「18 支 API 檔分歧」之釐清**：
   - 該 18 支差異是 2026-11-26 的舊開發 clone 快照 `caa7535ec` 落後於 2026-12-04 的 `e8b734d5`（`git diff --stat caa7535ec..e8b734d5 -- api/` 恰為 18 支檔案），該 18 支變更皆早已合入 `main`。
4. **`main` 領先 `e8b734d5` 的 6 筆提交**：
   - `a4f468c5`、`8b8a6409`、`71aeadf4`（CI queue SLO 與 nightly ratchet 修正）
   - `7a08d96a`（NEWS 6 維護撤場與 Google 空態回歸）
   - `5f1abb41`（PD-13 記錄離線 drawer 單例的請求來源）
   - `808876fe`（PD-20：`scripts/local-preview-server.mjs` 雙棧前景 3002 server 與 launchd 範本）

---

## 3. 固定正式 Node 路徑（移除 `~/.nvm` 依賴）

為避免 `~/.nvm` 升級或清快取導致正式服務中斷，建議在 `mac-mini` 上由現有已驗證的 Node `v24.13.1` 複製一份獨立工具鏈至 `/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1`（不另行安裝新版）：

```bash
mkdir -p /Volumes/JCV-Projects/runtime/_toolchains
if [[ ! -e /Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1 ]]; then
  cp -a "$HOME/.nvm/versions/node/v24.13.1" /Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1
fi
/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/node --version
# 預期輸出：v24.13.1
```

---

## 4. 打包與驗證不可變 Release（HA 於 mac-mini 執行）

正式 release 打包**預設必須**在隔離的暫存非 git 複本上套用私有覆蓋層（還原 persona B 的真實公司名、英文 id、檔名與白名單代號），再於該複本執行 `npm run build` 與打包驗證，確保公開庫永遠維持假名，而正式 release 具備真名與正確 storage key。

### 4.1 建立私有覆蓋對照檔（mac-mini，HA 執行）

1. **預設路徑與位置要求**：
   - 預設讀取 `~/.config/jcv/portfolio-dashboard/private-overlay.json`（亦可透過 `PD_PRIVATE_OVERLAY_PATH` 環境變數或 `--private-overlay <file>` 指定）。
   - 對照檔**必須**放在 git 版本庫與 release 目錄之外，**不得為 symlink**，檔案擁有者**必須**是執行打包的系統帳號，權限**必須**為 `0600`（`chmod 600`）。權限、擁有者或路徑不符時工具會直接中止（fail closed）。

2. **對照檔 JSON 格式（`schemaVersion: 1`，下例皆為佔位符，由 HA 於 mac-mini 填入真實對照值）**：

```json
{
  "schemaVersion": 1,
  "strings": {
    "zhName": { "from": "示範乙", "to": "<REAL_ZH_NAME>" },
    "enLower": { "from": "demoinsider", "to": "<real_lower>" },
    "enPascal": { "from": "Demoinsider", "to": "<Real_Pascal>" },
    "enUpper": { "from": "DEMOINSIDER", "to": "<REAL_UPPER>" }
  },
  "fileRenames": [
    {
      "from": "src/seedDataDemoinsider.js",
      "to": "src/seedData<Real_Pascal>.js"
    },
    {
      "from": "scripts/run-demoinsider-analysis.mjs",
      "to": "scripts/run-<real_lower>-analysis.mjs"
    }
  ],
  "stockCode": {
    "from": "9990",
    "to": "<REAL_4DIGIT_CODE>",
    "replaceFiles": [
      "src/seedDataDemoinsider.js",
      "src/seedData.js",
      "src/components/Header.jsx",
      "src/lib/viewModeContract.js",
      "src/data/companyProfiles.json",
      "src/data/themeClassification.json",
      "api/_lib/portfolio-policy.js",
      "api/_lib/trade-audit.js",
      "api/_lib/morning-note.js",
      "scripts/run-demoinsider-analysis.mjs",
      "agent-bridge-standalone/workers/morning-note-worker.mjs",
      "agent-bridge-standalone/workers/tw-events-worker.mjs"
    ],
    "preserveFiles": [
      "tests/api/valuation.test.js",
      "tests/lib/stockClassifier.test.js"
    ]
  }
}
```

3. **建立與鎖定權限**：

```bash
install -d -m 700 "$HOME/.config/jcv/portfolio-dashboard"
# 由 HA 在該路徑寫入上述 JSON（填入真實對照值，絕不寫入任何 git repo）
chmod 600 "$HOME/.config/jcv/portfolio-dashboard/private-overlay.json"
```

4. **`9990` 白名單異常處理（fail closed）**：
   - 覆蓋工具會在修改任何檔案前先全樹掃描字界 `9990`；若公開庫日後新增任何未列入 `replaceFiles` 或 `preserveFiles` 的檔案含有 `9990`（例如新測試數字），工具會直接中止並列出該檔名。
   - HA 應依該檔實際用途判斷：若屬於 persona B 組合／代號對照則補入 `replaceFiles`；若屬無關測試數字或原始即為 `9990` 之項目則補入 `preserveFiles`，再重跑打包。

### 4.2 打包、套用覆蓋與驗證不可變 Release

在 `mac-mini` 上準備乾淨的 source checkout（位於目標公開 commit SHA `<TARGET_SHA>`），先以固定 Node／npm 安裝建置相依（`npm ci --ignore-scripts`），再執行打包腳本（`--private-overlay` 預設讀取 `~/.config/jcv/portfolio-dashboard/private-overlay.json`，`--no-private-overlay` 僅限開發與 CI 測試）：

```bash
export PATH="/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin:$PATH"
TARGET_SHA="$(git rev-parse HEAD)"
RELEASE_ROOT="/Volumes/JCV-Projects/runtime/portfolio-dashboard/releases/${TARGET_SHA}"
OVERLAY_FILE="$HOME/.config/jcv/portfolio-dashboard/private-overlay.json"
RECEIPT_FILE="/Volumes/JCV-Projects/runtime/portfolio-dashboard/receipts/overlay-${TARGET_SHA}.json"

npm ci --ignore-scripts
node scripts/build-pd-release.mjs \
  --source "$(pwd)" \
  --out-root /Volumes/JCV-Projects/runtime/portfolio-dashboard/releases \
  --sha "${TARGET_SHA}" \
  --private-overlay "${OVERLAY_FILE}" \
  --overlay-receipt "${RECEIPT_FILE}" \
  --node-bin /Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/node \
  --npm-bin /Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/npm
```

打包完成後立即做只讀驗證（確認 release 完整性、`SHA256SUMS`、已套用私有覆蓋且無殘留佔位字樣，以及 receipt 與 manifest 一致；`--verify` 預設強制要求 `overlayDigest`，僅測試可用 `--allow-no-overlay` 略過；**注意 receipt、stdout、stderr 一律不會印出真實名稱或真實代號**）：

```bash
node scripts/build-pd-release.mjs --verify "${RELEASE_ROOT}"
# 預期輸出含：VERIFY OK ... overlay=<OVERLAY_DIGEST>
(cd "${RELEASE_ROOT}" && shasum -a 256 -c SHA256SUMS >/dev/null && echo "SHA256SUMS OK")
cat "${RELEASE_ROOT}/dist/release-manifest.json"
cat "${RECEIPT_FILE}"
```

確認釋出目錄與覆蓋成果特性：
- 內含預先於覆蓋複本上 build 好的 `dist/`（含 `dist/release-manifest.json`，其中 `targetSha` 維持公開 `<TARGET_SHA>` 並附帶 `overlayDigest`）、`api/`、`src/`（僅 API 執行期所需子集）、`scripts/`、`config/`、`agent-bridge-standalone/`（僅 `process-topology.mjs` 與 `auth-tiers.mjs`）、`package.json`、`package-lock.json`、`node_modules/`（`npm ci --omit=dev --ignore-scripts`）、`.jcv-release-manifest.json`（權限 `0600`）、`SHA256SUMS`。
- release 目錄內不得殘留「示範乙」或任何大小寫之 `demoinsider`（含檔名與 build 產物）。
- receipt（`0600`）存放在 release 目錄之外，僅記錄 `publicSha`、`overlaySha256`、`treeDigest`、`overlayDigest`、替換次數、修改與保留檔案路徑及雜湊；來源開發 clone 保持完全乾淨未被改動。
- 不含 `.codex`、`.claude`、`.gstack`、`.git`、`tests`、`docs`、`.env*`、`oauth.json`、`data/`、`blob-backup/`。
- 同一個 `<sha>` 若已存在，打包腳本會直接拒絕覆寫，保持不可變性。

---

## 5. 換版步驟 A：`com.portfolio.local-server`（埠 3002 靜態前端）

本節依循 [local-preview-3002.md](docs/runbooks/local-preview-3002.md) 與範本 `config/launchd/com.portfolio.local-server.plist.template` 執行。**服務期間不可原地替換 `dist/`**。

### 5.1 前置封存與環境檢查

```bash
UID_NUM="$(id -u)"
ARCHIVE_DIR="/Volumes/JCV-Projects/runtime/portfolio-dashboard/archive/$(date +%Y%m%d-%H%M%S)"
LOG_DIR="/Volumes/JCV-Projects/runtime/portfolio-dashboard/logs"
NODE_BIN="/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/node"
ACTIVE_LOCAL_PLIST="$HOME/Library/LaunchAgents/com.portfolio.local-server.plist"
mkdir -p "${ARCHIVE_DIR}" "${LOG_DIR}"

# 1. 封存舊 plist 與目前 launchd 狀態
launchctl print "gui/${UID_NUM}/com.portfolio.local-server" > "${ARCHIVE_DIR}/local-server.launchctl-print.txt" 2>&1 || true
launchctl print-disabled "gui/${UID_NUM}" > "${ARCHIVE_DIR}/launchctl-disabled.txt"
if [[ -f "${ACTIVE_LOCAL_PLIST}" ]]; then
  cp "${ACTIVE_LOCAL_PLIST}" "${ARCHIVE_DIR}/com.portfolio.local-server.plist.bak"
fi
```

### 5.2 產生新 plist 並驗證

於暫存位置產生 plist（不可寫入 `~/Library/LaunchAgents/` 直到舊版已卸載）：

```bash
: "${NODE_BIN:?}" "${RELEASE_ROOT:?}" "${LOG_DIR:?}"
STAGED_LOCAL_PLIST="${ARCHIVE_DIR}/com.portfolio.local-server.plist.new"
sed \
  -e "s|__NODE_BIN__|${NODE_BIN}|g" \
  -e "s|__RUNTIME_ROOT__|${RELEASE_ROOT}|g" \
  -e "s|__DIST_ROOT__|${RELEASE_ROOT}/dist|g" \
  -e "s|__LOG_DIR__|${LOG_DIR}|g" \
  "${RELEASE_ROOT}/config/launchd/com.portfolio.local-server.plist.template" > "${STAGED_LOCAL_PLIST}"

plutil -lint "${STAGED_LOCAL_PLIST}"
! plutil -p "${STAGED_LOCAL_PLIST}" | grep -E '__[A-Z0-9_]+__'
```

### 5.3 停舊、確認 3002 清空、起新

```bash
# 停舊並移出舊 plist
launchctl bootout "gui/${UID_NUM}/com.portfolio.local-server" || true
rm -f "${ACTIVE_LOCAL_PLIST}"

# 確認 3002 無任何 LISTEN（lsof 應回 exit 1 且無輸出；netstat 篩選後應為空）
lsof -nP -iTCP:3002 -sTCP:LISTEN; echo "lsof_exit=$?"
ns="$(mktemp)"
netstat -an -p tcp > "$ns"; echo "netstat_exit=$?"
awk '$6=="LISTEN" && $4 ~ /[.]3002$/' "$ns"
rm -f "$ns"
# 若上方仍有任何 listener，立即停止，不得啟動新版。

# 放入新 plist 並啟動
cp "${STAGED_LOCAL_PLIST}" "${ACTIVE_LOCAL_PLIST}"
launchctl bootstrap "gui/${UID_NUM}" "${ACTIVE_LOCAL_PLIST}"
launchctl print "gui/${UID_NUM}/com.portfolio.local-server" | head -n 30
```

### 5.4 3002 埠健康檢查

1. **啟動日誌檢查**：確認 `${LOG_DIR}/local-preview-3002.err.log` 最新一行含 `"event":"listening"`，且 `host: "::"`、`family: "IPv6"`、`ipv6Only: false`、`root` 指向 `${RELEASE_ROOT}/dist`、`node` 為 `v24.13.1`、`selfProbe` 涵蓋 `127.0.0.1`、`::1` 與原 tailnet IPv4（且原 tailnet IPv4 不在 `probeUnreachable`）。
2. **單一監聽 socket 檢查**：
   ```bash
   lsof -nP -iTCP:3002 -sTCP:LISTEN
   ns="$(mktemp)"; netstat -an -p tcp > "$ns" && awk '$6=="LISTEN" && $4 ~ /[.]3002$/' "$ns"; rm -f "$ns"
   # 預期僅一筆 tcp46 *.3002 LISTEN，PID 與 launchctl print 一致
   ```
3. **本機雙棧位元組驗證**：
   ```bash
   ASSET_PATH="$(sed -n 's/.*src="\/\([^"]*assets\/[^"]*\)".*/\1/p' "${RELEASE_ROOT}/dist/index.html" | head -n 1)"
   "${NODE_BIN}" "${RELEASE_ROOT}/scripts/local-preview-server.mjs" verify \
     --root "${RELEASE_ROOT}/dist" \
     --url "http://127.0.0.1:3002" \
     --url "http://[::1]:3002" \
     --asset "${ASSET_PATH}"
   ```
4. **遠端 MacBook 經 Tailscale 驗證（僅比位元組雜湊，不開應用業務流程）**：
   於 MacBook 執行 `curl -fsS http://mac-mini.taila0e378.ts.net:3002/ | shasum -a 256` 與 `${ASSET_PATH}` 雜湊比對，須與 `${RELEASE_ROOT}/dist/index.html` 一致；連續三個 60 秒槽無重啟、PID 不變。

---

## 6. 換版步驟 B：`local.jcv.pd-api`（正式 API）

### 6.1 前置封存與唯讀核對舊 plist 路徑（不讀 `.env.local` 值）

```bash
ACTIVE_API_PLIST="$HOME/Library/LaunchAgents/local.jcv.pd-api.plist"
launchctl print "gui/${UID_NUM}/local.jcv.pd-api" > "${ARCHIVE_DIR}/pd-api.launchctl-print.txt" 2>&1 || true
if [[ -f "${ACTIVE_API_PLIST}" ]]; then
  cp "${ACTIVE_API_PLIST}" "${ARCHIVE_DIR}/local.jcv.pd-api.plist.bak"
  # 僅檢視非機密路徑／監聽鍵（DEPLOY_ENV_DIR / STORAGE_LOCAL_DATA_DIR / HOST / PORT / WorkingDirectory），絕不讀取或印出 .env.local 內容
  plutil -p "${ACTIVE_API_PLIST}" | grep -E '"(DEPLOY_ENV_DIR|STORAGE_LOCAL_DATA_DIR|HOST|PORT|WorkingDirectory)"'
fi
```

確認從舊 plist 讀到的 `DEPLOY_ENV_DIR` 與 `STORAGE_LOCAL_DATA_DIR` 指向正式目錄（若原設定仍指向開發 clone，需先經本人核准獨立環境目錄再填入下列變數；切勿直接沿用開發 clone 路徑），並確認 `HOST` 為 `127.0.0.1`（若不同則須與本機反向代理對齊）。

### 6.2 產生新 plist、驗證並切換

將以下變數替換為第 6.1 步核對到的正式非機密路徑與埠（例如 `API_PORT=3000`）：

```bash
NODE_BIN_DIR="/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin"
STAGED_API_PLIST="${ARCHIVE_DIR}/local.jcv.pd-api.plist.new"
# 請先由 6.1 步填入並確認全部必填變數非空：DEPLOY_ENV_DIR、STORAGE_LOCAL_DATA_DIR、API_PORT
: "${NODE_BIN:?}" "${NODE_BIN_DIR:?}" "${TARGET_SHA:?}" "${RELEASE_ROOT:?}" "${DEPLOY_ENV_DIR:?}" "${STORAGE_LOCAL_DATA_DIR:?}" "${HOME:?}" "${API_PORT:?}" "${LOG_DIR:?}"
sed \
  -e "s|__NODE_BIN__|${NODE_BIN}|g" \
  -e "s|__NODE_BIN_DIR__|${NODE_BIN_DIR}|g" \
  -e "s|__RELEASE_ROOT__|${RELEASE_ROOT}|g" \
  -e "s|__TARGET_SHA__|${TARGET_SHA}|g" \
  -e "s|__DEPLOY_ENV_DIR__|${DEPLOY_ENV_DIR}|g" \
  -e "s|__STORAGE_LOCAL_DATA_DIR__|${STORAGE_LOCAL_DATA_DIR}|g" \
  -e "s|__HOME__|${HOME}|g" \
  -e "s|__API_PORT__|${API_PORT}|g" \
  -e "s|__LOG_DIR__|${LOG_DIR}|g" \
  "${RELEASE_ROOT}/config/launchd/local.jcv.pd-api.plist.template" > "${STAGED_API_PLIST}"

plutil -lint "${STAGED_API_PLIST}"
# 以 plutil -p 解析實際設定鍵值，確認無 ~/.nvm、開發複本字樣或未替換 placeholder
! plutil -p "${STAGED_API_PLIST}" | grep -E '\.nvm|96b7ddec-copy|app/test|api-release|__[A-Z0-9_]+__'

launchctl bootout "gui/${UID_NUM}/local.jcv.pd-api" || true
rm -f "${ACTIVE_API_PLIST}"

# 確認舊 API 程序已完全釋放監聽埠（lsof 應回 exit 1 且無輸出）；若仍被占用則停止，不得啟動新版
lsof -nP -iTCP:"${API_PORT}" -sTCP:LISTEN; echo "lsof_exit=$?"

cp "${STAGED_API_PLIST}" "${ACTIVE_API_PLIST}"
launchctl bootstrap "gui/${UID_NUM}" "${ACTIVE_API_PLIST}"
```

### 6.3 API 健康檢查

```bash
curl -fsS -D - "http://127.0.0.1:${API_PORT}/healthz"
```

預期：
- HTTP `200 OK`，Header 含 `X-Build-SHA: <TARGET_SHA>`（維持公開 main SHA，供漂移監控比對）與 `X-Overlay-Digest: <OVERLAY_DIGEST>`（與 `dist/release-manifest.json` 及 receipt 內的 `overlayDigest` 一致）。
- JSON body 含 `"ok": true`、`"gitCommit": "<TARGET_SHA>"`、`"overlayDigest": "<OVERLAY_DIGEST>"`、`"releasePath": "/Volumes/JCV-Projects/runtime/portfolio-dashboard/releases/<TARGET_SHA>"`、`"routeCount"` > 0。
- `ps -p "$(launchctl print "gui/${UID_NUM}/local.jcv.pd-api" | awk '/pid =/{print $3; exit}')" -o comm=` 顯示 `/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/node`。

---

## 7. 移除已失效的 `com.jcv.intraday.watch-2344.plist`

`com.jcv.intraday.watch-2344.plist` 指向已不存在的內碟舊路徑 `~/app/test/scripts/intraday-alerts/watch_stock.py`，須於本次切換窗口清理：

```bash
WATCH_PLIST="$HOME/Library/LaunchAgents/com.jcv.intraday.watch-2344.plist"

# 1. 檢查並先封存（以防誤刪）
launchctl print "gui/${UID_NUM}/com.jcv.intraday.watch-2344" > "${ARCHIVE_DIR}/watch-2344.print.txt" 2>&1 || true
if [[ -f "${WATCH_PLIST}" ]]; then
  cp "${WATCH_PLIST}" "${ARCHIVE_DIR}/com.jcv.intraday.watch-2344.plist.bak"
fi

# 2. 若仍載入則卸載，接著移除 plist
launchctl bootout "gui/${UID_NUM}/com.jcv.intraday.watch-2344" 2>/dev/null || true
rm -f "${WATCH_PLIST}"

# 3. 驗證已完全清除
launchctl list | grep -F "com.jcv.intraday.watch-2344" || echo "watch-2344 removed OK"
ls -la "${WATCH_PLIST}" 2>&1 || true
```

---

## 8. 回退步驟

**原則：舊 release 目錄（如 `e8b734d5.../api-release` 或先前已覆蓋驗證過之 `<PREV_SHA>`）於回退觀察期結束前保留不刪。不可變 release 一旦打包完成便已包含完整覆蓋產物，切回舊 release 不需重新套用對照檔；若在打包或驗收階段發現對照檔內容有誤，應修正 `private-overlay.json` 後另建乾淨 release 目錄，禁止原地修改已上線的 release 目錄。**

### 8.1 `com.portfolio.local-server` 回退（依 PD-20 規則）

- 若新 release 有異常：
  1. 執行 `launchctl bootout "gui/${UID_NUM}/com.portfolio.local-server" || true` 並 `rm -f "${ACTIVE_LOCAL_PLIST}"`。
  2. **預設停在卸載狀態**（不直接還原舊 `96b7ddec-copy` 每 60 秒寫 `/tmp/local-server.pid` 並 `kill` 的舊 job，以免誤殺旁觀程序；詳見 [local-preview-3002.md](docs/runbooks/local-preview-3002.md)）。
  3. 若已有前一個同樣採用 `local-preview-server.mjs` 的不可變 release（`<PREV_SHA>`），可由 `<PREV_SHA>` 內的 `config/launchd/com.portfolio.local-server.plist.template` 重新替換 `__RUNTIME_ROOT__` 與 `__DIST_ROOT__` 指回 `<PREV_SHA>`，通過 `plutil -lint` 後依第 5.3～5.4 步重新 `bootstrap` 與驗收。

### 8.2 `local.jcv.pd-api` 回退

1. 卸載新版、移除新版 plist，並確認監聽埠已清空（`lsof_exit=1` 且無輸出）：
   ```bash
   launchctl bootout "gui/${UID_NUM}/local.jcv.pd-api" || true
   rm -f "${ACTIVE_API_PLIST}"
   lsof -nP -iTCP:"${API_PORT}" -sTCP:LISTEN; echo "lsof_exit=$?"
   ```
2. 還原第 6.1 步封存的舊 plist 並重新載入：
   ```bash
   cp "${ARCHIVE_DIR}/local.jcv.pd-api.plist.bak" "${ACTIVE_API_PLIST}"
   plutil -lint "${ACTIVE_API_PLIST}"
   launchctl bootstrap "gui/${UID_NUM}" "${ACTIVE_API_PLIST}"
   ```
3. 驗證回退後健康狀態：
   ```bash
   curl -fsS -D - "http://127.0.0.1:${API_PORT}/healthz"
   ```
   確認回應 `200 OK`，`gitCommit` 回到原版本（如 `e8b734d55b7c5a647c1872241b8388e29048753c`）。

---

## 9. 自然驗收點（切換後必驗清單）

1. **脫離開發複本與 `~/.nvm`**：`plutil -p` 檢視 `~/Library/LaunchAgents/com.portfolio.local-server.plist` 與 `local.jcv.pd-api.plist`，確認零筆指向 `~/.nvm`、`96b7ddec-copy`、`~/app/test` 或 `npx`。
2. **不可變與雜湊完整性**：於 `${RELEASE_ROOT}` 內執行 `shasum -a 256 -c SHA256SUMS`，並從來源 repo checkout 執行 `${NODE_BIN} scripts/build-pd-release.mjs --verify "${RELEASE_ROOT}"`，兩者皆須 exit 0。
3. **埠 3002 與瀏覽器來源**：本機 `http://127.0.0.1:3002`、`http://[::1]:3002` 與 MacBook Tailscale `:3002`（見 [SERVER_ACCESS_GUIDE.md](docs/SERVER_ACCESS_GUIDE.md)）之 HTML 與主要 asset SHA-256 一致，且 `netstat` 僅見單筆 `tcp46 *.3002 LISTEN`。
4. **API 健康、版本識別與路由**：`http://127.0.0.1:${API_PORT}/healthz` 回傳 `ok: true`、`gitCommit == ${TARGET_SHA}`、`overlayDigest == ${OVERLAY_DIGEST}`、`releasePath == ${RELEASE_ROOT}`、`routeCount > 0`，HTTP Header 含 `X-Build-SHA: ${TARGET_SHA}` 與 `X-Overlay-Digest: ${OVERLAY_DIGEST}`，且 `http://127.0.0.1:3002/release-manifest.json` 之 `targetSha` 與 `overlayDigest` 與其一致。
5. **覆蓋完整與無洩漏**：receipt 檔案權限為 `0600` 且位於 release 目錄外，`verification.residualZhNameCount == 0`、`verification.residualEnInsensitiveCount == 0`、`verification.unlistedStockCodeFileCount == 0`，且 receipt 內容不含任何真實名稱或真實代號。
6. **失效排程已移除**：`launchctl list` 無 `com.jcv.intraday.watch-2344`，對應 plist 不存在。
7. **重登持久驗證**：於 HA 窗口內登出並重新登入 mac-mini GUI session 後，重跑第 3、4、6 項確認只載入新 release 兩側服務。
