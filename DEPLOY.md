# PD 正式網站與 API 部署指南（mac-mini 單一正式版）

最後更新：2026-12-11
適用票號：PD-1、PD-2（W2-4）、PD-4（對應既有 3002 Runbook：[local-preview-3002.md](docs/runbooks/local-preview-3002.md)）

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
      "scripts/data/seed-security-names.json",
      "scripts/run-demoinsider-analysis.mjs",
      "agent-bridge-standalone/workers/morning-note-worker.mjs",
      "agent-bridge-standalone/workers/tw-events-worker.mjs"
    ],
    "preserveFiles": ["tests/api/valuation.test.js", "tests/lib/stockClassifier.test.js"]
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

> **⚠️ 已接上拉取式 CD 者勿用本節**：若本機已照 [deploy/cd/MIGRATION.md](deploy/cd/MIGRATION.md) 完成遷移（plist 已改指 `current` symlink），**不得**再照第 5、6 節重裝 plist——這兩節的範本會把 plist 指回固定的 `releases/<sha>`，導致 `cd-puller` 切換 `current` 後服務不跟進、自動換版直接失效。已遷移環境請改看 [deploy/cd/MIGRATION.md](deploy/cd/MIGRATION.md)。

> **PD-31 首次上線**：已接 CD 的環境，HA 須在合併前停用 `registry.json` 的 PD 項目。CD 的新版健康檢查要求匿名 bootstrap 回 `401`，現行 Web plist 缺轉接設定時會回 `405`，導致自動換版回退。停用期間依 [MIGRATION.md §4.1](deploy/cd/MIGRATION.md#41-已接-cd-的環境首次上線-pd-31) 手動準備並切換目標 release，用本版遷移工具的 `plists --web-htpasswd-file … --web-proxy-secret-file …` 補上路徑，維持 `127.0.0.1`，再 `reload`。確認本機匿名 bootstrap 回 `401`，並完成遷移驗收後才重新開 CD。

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
TEMPLATE_SRC="${RELEASE_ROOT}/config/launchd/com.portfolio.local-server.plist.template"
# PD-31：沿用 LAN Apache 的帳密檔與密鑰檔（只填路徑，不讀、不印內容）
JCV_APACHE_DIR="$HOME/.config/jcv/portfolio-dashboard/apache"
HTPASSWD_FILE="${JCV_APACHE_DIR}/htpasswd"
PROXY_SECRET_FILE="${JCV_APACHE_DIR}/proxy-secret.conf"
API_PORT="${API_PORT:-3000}"
STAGED_LOCAL_PLIST="${ARCHIVE_DIR}/com.portfolio.local-server.plist.new"
unset CHECK_AUTH_OK
rm -f "${STAGED_LOCAL_PLIST}"
# check-auth 須 exit 0（只印帳號數、雜湊種類、上游；不印帳號名、雜湊、密鑰或檔案路徑）。
# CHECK_AUTH_OK 只在 check-auth、產生 plist、plutil 語法檢查、佔位符檢查「全部」通過後才設；
# 任一步失敗就停在這裡：刪掉半成品、不往下做 5.3（舊服務照跑）。修好後從 5.2 開頭重來。
if "${NODE_BIN}" "${RELEASE_ROOT}/scripts/local-preview-server.mjs" check-auth \
  --htpasswd "${HTPASSWD_FILE}" --proxy-secret-file "${PROXY_SECRET_FILE}" \
  --api-upstream "http://127.0.0.1:${API_PORT}"; then
  sed \
    -e "s|__NODE_BIN__|${NODE_BIN}|g" \
    -e "s|__RUNTIME_ROOT__|${RELEASE_ROOT}|g" \
    -e "s|__DIST_ROOT__|${RELEASE_ROOT}/dist|g" \
    -e "s|__LOG_DIR__|${LOG_DIR}|g" \
    -e "s|__HTPASSWD_FILE__|${HTPASSWD_FILE}|g" \
    -e "s|__PROXY_SECRET_FILE__|${PROXY_SECRET_FILE}|g" \
    -e "s|__API_PORT__|${API_PORT}|g" \
    "${TEMPLATE_SRC}" > "${STAGED_LOCAL_PLIST}" \
    && plutil -lint "${STAGED_LOCAL_PLIST}" \
    && ! plutil -p "${STAGED_LOCAL_PLIST}" | grep -qE '__[A-Z0-9_]+__' \
    && CHECK_AUTH_OK=1
fi
if [ "${CHECK_AUTH_OK:-}" != 1 ]; then
  rm -f "${STAGED_LOCAL_PLIST}"
  echo "5.2 未通過（check-auth、產生 plist、plutil 或佔位符檢查失敗）：中止換版，不停舊服務" >&2
fi
```

### 5.3 停舊、確認 3002 清空、起新

整段一次貼上執行（bash、zsh 都可）。**三個條件全部成立才啟動新版**：舊服務卸載成功（或原本就沒載入）、3002 確認沒有任何 listener、新 plist 複製到生效位置且內容一致。任一不成立就不覆寫生效 plist、不啟動，印出原因後停下（舊 plist 備份在 `${ARCHIVE_DIR}`，依 §8.1 處理）。

```bash
LOCAL_TARGET="gui/${UID_NUM}/com.portfolio.local-server"
BOOTOUT_OK=0
PORT_CLEAR=0
START_OK=0
if [ "${CHECK_AUTH_OK:-}" = 1 ] && [ -s "${STAGED_LOCAL_PLIST}" ]; then
  # 1. 卸載舊服務：有載入就必須 bootout 成功；原本沒載入也算成功
  if launchctl print "${LOCAL_TARGET}" >/dev/null 2>&1; then
    launchctl bootout "${LOCAL_TARGET}" && BOOTOUT_OK=1
  else
    BOOTOUT_OK=1
  fi
  # 2. 等 3002 清空（最多 30 秒）：netstat 要跑成功且篩不到 LISTEN，lsof 也查不到
  if [ "${BOOTOUT_OK}" = 1 ]; then
    i=0
    while [ "$i" -lt 30 ]; do
      ns="$(mktemp)"
      if netstat -an -p tcp > "$ns" \
        && ! awk '$6=="LISTEN" && $4 ~ /[.]3002$/ {found=1} END {exit !found}' "$ns" \
        && ! lsof -nP -iTCP:3002 -sTCP:LISTEN >/dev/null 2>&1; then
        PORT_CLEAR=1
      fi
      rm -f "$ns"
      [ "${PORT_CLEAR}" = 1 ] && break
      sleep 1
      i=$((i + 1))
    done
  fi
  # 3. 放入新 plist（複製成功且內容一致）後才啟動
  if [ "${PORT_CLEAR}" = 1 ] \
    && cp "${STAGED_LOCAL_PLIST}" "${ACTIVE_LOCAL_PLIST}" \
    && cmp -s "${STAGED_LOCAL_PLIST}" "${ACTIVE_LOCAL_PLIST}"; then
    START_OK=1
    launchctl bootstrap "gui/${UID_NUM}" "${ACTIVE_LOCAL_PLIST}"
  else
    echo "5.3 中止：不啟動新版（BOOTOUT_OK=${BOOTOUT_OK} PORT_CLEAR=${PORT_CLEAR}）。bootout 失敗＝舊服務可能還在跑、生效 plist 未動；3002 仍有 listener＝有別的程序佔埠，不終止它；兩者都成立但複製失敗＝檢查磁碟與權限。舊 plist 備份在 ${ARCHIVE_DIR}，依 §8.1 處理" >&2
  fi
else
  echo "5.2 未通過：不停舊服務，停止換版" >&2
fi
echo "BOOTOUT_OK=${BOOTOUT_OK} PORT_CLEAR=${PORT_CLEAR} START_OK=${START_OK}"
[ "${START_OK}" = 1 ] && launchctl print "${LOCAL_TARGET}" | head -n 30
```

### 5.4 3002 埠健康檢查

1. **啟動日誌檢查**：確認 `${LOG_DIR}/local-preview-3002.err.log` 最新一行含 `"event":"listening"`，且 `host: "127.0.0.1"`、`family: "IPv4"`、`root` 指向 `${RELEASE_ROOT}/dist`、`node` 為 `v24.13.1`、`selfProbe` 為 `["127.0.0.1"]`、`sourcePolicy: "loopback+tailnet"`、`apiProxy.upstream` 為 `http://127.0.0.1:${API_PORT}`。PD-31 第 5 輪起範本固定只聽本機。回退到沒有帳密能力的舊版前，先確認 Serve 不會把未受保護的內容轉給遠端。只要有規則轉到本機 3002 卻未驗證登入，換版與還原都會中止驗收。此時服務已啟動，驗收失敗不會自動關閉轉發。
2. **單一監聽 socket、只聽本機**：
   ```bash
   lsof -nP -iTCP:3002 -sTCP:LISTEN
   ns="$(mktemp)"; netstat -an -p tcp > "$ns" && awk '$6=="LISTEN" && $4 ~ /[.]3002$/' "$ns"; rm -f "$ns"
   # 預期僅一筆 127.0.0.1.3002 LISTEN（不得出現 *.3002 或 tcp46），PID 與 launchctl print 一致
   ```
3. **本機位元組驗證**：
   ```bash
   ASSET_PATH="$(sed -n 's/.*src="\/\([^"]*assets\/[^"]*\)".*/\1/p' "${RELEASE_ROOT}/dist/index.html" | head -n 1)"
   "${NODE_BIN}" "${RELEASE_ROOT}/scripts/local-preview-server.mjs" verify \
     --root "${RELEASE_ROOT}/dist" \
     --url "http://127.0.0.1:3002" \
     --asset "${ASSET_PATH}"
   ```
4. **遠端連線（MacBook 驗證）**。當場取得區網位址和 tailnet 名稱，不記錄實值。用 `curl -sS -m 5 -o /dev/null -w '%{http_code}\n' http://<LAN_IP>:3002/` 檢查區網，再換成 `http://<TAILNET_HOST>:3002/` 檢查 tailnet。區網必須連不上。tailnet 只允許經核准的 Tailscale Serve 轉發，須同時確認第 2 項的實際監聽位置及下列設定。若發現直接對外監聽，立即 `launchctl bootout` 並排查 plist 的 `--host`。新增轉發仍須 HA 與本人同意。

   `reload` 和 `restore` 驗收 3002 時，除了逐一探測本機網卡，也會執行 `tailscale serve status --json`，即使 tailnet 無法直連 3002 也會查。執行檔預設為 `/usr/local/bin/tailscale`，可用 `PD_MIG_TAILSCALE_BIN` 指定絕對路徑。明確指定路徑卻找不到執行檔時，驗收中止，即使指定的是預設路徑也一樣。只有未指定路徑、預設執行檔不存在且 tailnet 無法直連 3002 時，才略過 Serve 檢查。其他網段可達、查詢失敗或格式異常都會中止。

   檢查涵蓋所有埠及前景工作階段。要轉到本機 3002，只允許 TCP 3002 啟用 HTTP 或 HTTPS，且 Web 3002 的每組規則都要有 handler，每個 handler 只能用 `Proxy` 轉到 `http://127.0.0.1:3002` 或 `http://localhost:3002`。其他埠的 Web 轉發和任何埠的 `TCPForward` 都不得指向目的埠 3002，無論主機名稱或位址。純數字目標視為埠號。目標缺埠、埠號不是半形數字、超出 1–65535 或格式無法解析，都會中止。

   [Funnel 只能開在 443、8443、10000](https://tailscale.com/docs/features/tailscale-funnel)。任何轉到 3002 的埠開啟 Funnel 都會中止。其他服務使用 Funnel 不影響本項驗收。

   成功收據的 `web_loopback_only_checked_addrs` 包含全部探測，`web_tailnet_serve_exempt_addrs` 只計豁免數。`web_tailnet_serve_checked` 在完成 Serve 查驗時為 `true`，即使豁免數為零也一樣。略過查驗或使用排練埠時為 `false`。設定檢查無法辨認實際接聽的程序，第 2 項仍須另驗。
5. **登入與 API 轉接（PD-31）**：本機確認 `curl -sS -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:3002/api/session/bootstrap` 回 `401`（回 `405` 代表轉接沒開；PD-31 第 5 輪起 `pd-cd.mjs healthcheck` 對有轉接功能的版本也會擋 `405`）。本機或經核准的 tailnet 入口開頁時跳出登入框、輸入帳密後畫面不再停在「登入驗證暫時失敗」，持倉、事件、新聞可見。

---

## 6. 換版步驟 B：`local.jcv.pd-api`（正式 API）

> **⚠️ 已接上拉取式 CD 者勿用本節**：若本機已照 [deploy/cd/MIGRATION.md](deploy/cd/MIGRATION.md) 完成遷移（plist 已改指 `current` symlink），**不得**再照第 5、6 節重裝 plist——這兩節的範本會把 plist 指回固定的 `releases/<sha>`（且重新寫入固定版本環境變數），導致自動換版失效甚至拒啟。已遷移環境請改看 [deploy/cd/MIGRATION.md](deploy/cd/MIGRATION.md)。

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

> **已接拉取式 CD 的環境請跳過 §8.1、§8.2。** 這兩節只適用固定版 plist。要撤回整套 CD 遷移，依 [MIGRATION.md §7](deploy/cd/MIGRATION.md) 先持鎖停用 PD 再還原。仍使用 `current` 換版或回退時，依下列步驟保留執行期紀錄。

**CD 換版、回退與既有紀錄**

1. 由獲授權的操作者依 [MIGRATION.md §3、§4](deploy/cd/MIGRATION.md) 停用 PD 自動換版，暫停相關寫入，備份來源和目的檔。使用新版遷移工具及原 `--backup-dir`。已有服務也要重跑 `plists` 和 `reload`，由後者透過 `launchctl` 卸載及重新載入服務。只切換 `current` 不會更新環境變數。
2. `link` 將目標版頂層只有一般 `*.jsonl` 的 `logs/`、只含 `llm-bus/pending-decisions.jsonl` 的 `coordination/` 分別整包移到 `<runtime>/archived-logs-<sha>-<隨機值>/`，並印出位置。原有 `--verify` 和 `verify_sha256sums` 都通過後，才併入該版本的封存。目標版封存必須成功併入才能切換。
3. 交易紀錄和差異日誌按原檔名附加到 `<runtime>/logs/`，待決事項附加到 `<runtime>/pending-decisions.jsonl`。若 plist 已指定安全且在 releases 外的絕對路徑，分別沿用 `TRADE_AUDIT_LOG_DIR`、`STORAGE_DIVERGENCE_LOG_DIR`、`PENDING_DECISIONS_PATH`。核對新舊紀錄都能讀到，再依 §5、§6 完成驗收及恢復寫入。

**現行版與固定版**只作為補收資料的來源。`link` 和 `plists` 會嘗試讀取切換前的 `current` 和 API plist 指向的版本。遇到雜檔、空的日誌目錄、來源仍在寫入或無法安全匯入時，會印出警告並記在收據的 `runtime_warnings`，繼續切換或更新 plist。請保留警告所列的來源，按下方人工合併步驟核對缺漏。切換後重跑命令可能已找不到原來的來源。

**回退到 PD-39 之前的版本**時，`link` 若偵測不到目標程式讀取 `TRADE_AUDIT_LOG_DIR`，會警告並照常切換。舊版預設只讀寫 `<舊版>/logs/`，回退期間看不到版本外的交易紀錄。回到新版時，`link` 會從當時的 `current` 嘗試併回舊版新增的紀錄。按以下步驟核對或人工回寫。

1. 先停寫並備份雙方的 `trade-audit-YYYY-MM.jsonl`。依 plist 確認版本外的位置（預設 `<runtime>/logs/`）。若舊版另有 `WORKSPACE_ROOT`，先確認實際日誌位置。
2. 回退期間若必須在舊版查歷史交易，在 `link` 驗證並切換後、恢復服務前，依下方人工合併方式從外部同名月誌補到舊版的日誌目錄。只附加缺少的紀錄，保留外部原件。這些執行期日誌會讓直接執行的 `--verify` 拒絕該版，之後切換仍須使用新版 `link`。
3. 回到新版後，核對收據和回退期間最後一筆交易。若有警告或缺漏，從備份或舊版月誌反向補入外部同名檔，核對新版可讀、未重複，再恢復寫入。

**遇到壞行時**，`link` 和 `plists` 會繼續匯入正常紀錄。來源中無法解析的非空行或非 JSON 物件會以原始位元組附加到 `<runtime>/rejected-logs-<來源 sha>/<原檔名>`（權限 `0600`），同一份來源重跑不會重複寫入。目的檔既有壞行只略過並計數，保留原文。若目的檔尾端缺換行，僅在附加新資料時補換行。目標版封存的拒收檔無法安全寫入時仍會中止。

查看 `receipt-link.json` 或 `receipt-plists.json` 的 `runtime_files`。每個成功處理的來源檔列出拒收行數 `rejected_lines`、本次新增拒收行數 `rejected_appended`、拒收檔位置 `reject_file`、目的檔略過行數 `destination_invalid_lines`、重複略過筆數 `duplicates_skipped`。沒有備份目錄的 `link` 若有合併紀錄或警告，會另寫 `<runtime>/receipt-link-runtime.json`。請核對 SHA 和時間，該檔只記錄合併結果與警告。封存、拒收檔與收據都要保留至回退觀察期結束，核對資料和備份後再依授權清理。

**待決事項**按附加順序重建。自動合併前先核對同一 ID 的事件順序，避免舊的待決紀錄接在較新的回答後面，讓已回答的問題重新出現。讀取端仍會拒絕目的檔中的壞行。`destination_invalid_lines` 非零時，須另行核對、修復並驗證讀取。

**目標版驗證或封存合併失敗時**，`link` 會保留封存且不切換 `current`。先人工核對失敗的 SHA、封存內容與兩道驗證的錯誤，確認版本完整性後才重跑。若有部分紀錄已附加，重跑會依逐行 SHA-256 和出現次數補齊缺行。勿清空目的檔或整包重複串接。

如需人工合併，保持停寫，另存雙方原件。只處理已核實來源的 `logs/trade-audit-*.jsonl`、`logs/storage-divergence-*.jsonl` 和 `coordination/llm-bus/pending-decisions.jsonl`。逐檔核對上列有效目的路徑，逐行解析 JSON 物件，排除換行符後比對原文摘要和次數。按來源順序只附加不足的筆數，檔尾若沒有換行先補換行。遇到殘行或同一待決事項的狀態衝突，先停下核實事件順序。核對原有前綴未變、交易紀錄、差異日誌和待決事項都可讀，再重跑原步驟確認新增零筆。其餘檔案留在封存。

**原則：舊 release 目錄（如 `e8b734d5.../api-release` 或先前已覆蓋驗證過之 `<PREV_SHA>`）於回退觀察期結束前保留不刪。不可變 release 一旦打包完成便已包含完整覆蓋產物，切回舊 release 不需重新套用對照檔；若在打包或驗收階段發現對照檔內容有誤，應修正 `private-overlay.json` 後另建乾淨 release 目錄，禁止原地修改已上線的 release 目錄。**

### 8.1 `com.portfolio.local-server` 回退（依 PD-20 規則）

- 若新 release 有異常：
  1. 執行 `launchctl bootout "gui/${UID_NUM}/com.portfolio.local-server" || true` 並 `rm -f "${ACTIVE_LOCAL_PLIST}"`。
  2. **預設停在卸載狀態**（不直接還原舊 `96b7ddec-copy` 每 60 秒寫 `/tmp/local-server.pid` 並 `kill` 的舊 job，以免誤殺旁觀程序；詳見 [local-preview-3002.md](docs/runbooks/local-preview-3002.md)）。
  3. 若已有前一個同樣採用 `local-preview-server.mjs` 的不可變 release（`<PREV_SHA>`），先固定範本來源，再改回退目標。把 `<PD31_RELEASE_ROOT>` 填成本次部署使用的 PD-31 或更新版 release 的絕對路徑，把 `<PREV_RELEASE_ROOT>` 填成上一版 release 的絕對路徑。
     ```bash
     TEMPLATE_SRC="<PD31_RELEASE_ROOT>/config/launchd/com.portfolio.local-server.plist.template"
     RELEASE_ROOT="<PREV_RELEASE_ROOT>"
     ```
     執行第 5.2 步時，把其中的 `TEMPLATE_SRC=` 那行替換成上方設定。`sed` 從本版範本讀取，並用 `${RELEASE_ROOT}` 填入上一版程式及 `dist` 路徑。本版範本固定 `--host 127.0.0.1`，舊 server 也接受這個參數，且會忽略 `PD_PREVIEW_*` 環境變數。若上一版 server 沒有轉接功能，跳過 `check-auth`，執行第 5.2 步的參數設定與清理，再單獨執行 `sed` 產生 plist，通過 `plutil -lint` 與佔位符檢查後才設 `CHECK_AUTH_OK=1`。啟動前以 `plutil -p "${STAGED_LOCAL_PLIST}" | grep -A1 -- '--host'` 確認下一行是 `127.0.0.1`，再依第 5.3 步重新 `bootstrap`，並照第 5.4 步第 2、4 項確認只聽本機、遠端連不上。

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
3. **埠 3002 只聽本機且 API 要登入**：`netstat` 僅見單筆 `tcp4`、本機位址 `127.0.0.1.3002`、狀態 `LISTEN`。本機 HTML 與主要 asset SHA-256 依第 5.4 步第 3 項核對。區網不得連通，tailnet 僅允許第 5.4 步第 4 項的 Serve 轉發。本機不帶帳密 `POST http://127.0.0.1:3002/api/session/bootstrap` 須回 `401`。
4. **API 健康、版本識別與路由**：`http://127.0.0.1:${API_PORT}/healthz` 回傳 `ok: true`、`gitCommit == ${TARGET_SHA}`、`overlayDigest == ${OVERLAY_DIGEST}`、`releasePath == ${RELEASE_ROOT}`、`routeCount > 0`，HTTP Header 含 `X-Build-SHA: ${TARGET_SHA}` 與 `X-Overlay-Digest: ${OVERLAY_DIGEST}`，且 `http://127.0.0.1:3002/release-manifest.json` 之 `targetSha` 與 `overlayDigest` 與其一致。
5. **覆蓋完整與無洩漏**：receipt 檔案權限為 `0600` 且位於 release 目錄外，`verification.residualZhNameCount == 0`、`verification.residualEnInsensitiveCount == 0`、`verification.unlistedStockCodeFileCount == 0`，且 receipt 內容不含任何真實名稱或真實代號。
6. **失效排程已移除**：`launchctl list` 無 `com.jcv.intraday.watch-2344`，對應 plist 不存在。
7. **重登持久驗證**：於 HA 窗口內登出並重新登入 mac-mini GUI session 後，重跑第 3、4、6 項確認只載入新 release 兩側服務。

---

## 10. W2-4（PD-2）：拔除 `@vercel/blob` 強相依、修正 `NODE_ENV=production` 誤判與告警接 Telegram

> 適用對象：`mac-mini` 正式環境（`/Volumes/JCV-Projects/runtime/portfolio-dashboard/`），由 HA 於 PD-1 release 流程之上執行換版與驗證；本票（PD-2／W2-4）僅改程式碼與文件，不直接碰正式機、不新增任何 `launchd` 排程。

### 10.1 變更摘要

1. **`NODE_ENV=production` 明確進入 production 模式**：
   - `api/_lib/runtime-env.js` 與 `api/_lib/local-env.js` 匯出 `isProductionRuntimeEnv()`；當 `VERCEL` 為真或 `NODE_ENV === 'production'`（即使同時存在 `APP_ENV=development`）或 `APP_ENV`／`VERCEL_ENV` 解析為 `'production'` 時，明確判定為 production，`loadLocalEnvIfPresent()` 不再讀取 `cwd/.env.local` 或 `.env`。
   - `api/_lib/ai-provider.js` 改用 `isProductionRuntimeEnv()`；在 `NODE_ENV=production` 下優先走 `AI_API_KEY`／`ANTHROPIC_API_KEY`，不再誤用 `ANTHROPIC_VM_KEY_FALLBACK`。
2. **拔除殘留 `@vercel/blob` 強相依與過期靜態研究檔**：
   - `api/cron/collect-daily-events.js` 移除 `PUB_BLOB_READ_WRITE_TOKEN` 硬性 500 檢查與 `loadGeminiCalendarEvents()` 呼叫。
   - `api/_lib/singleton-store.js` 於 `isProductionRuntimeEnv()` 成立且未明確設定 `STORAGE_PRIMARY_*`（fallback 為 `'vercel'`）時，顯式 fail-closed 拋出 `PrimaryStoreNotConfiguredError`（`code: 'STORAGE_PRIMARY_NOT_CONFIGURED'`），不再靜默退回 `'vercel'`。
   - `api/cron/snapshot-portfolios.js` 拔除 `BLOB_READ_WRITE_TOKEN` 硬性 500 檢查；在 `isProductionRuntimeEnv()` 下要求明確設定 `STORAGE_PRIMARY_PORTFOLIO_HOLDINGS`（未設定時顯式 fail-closed 拋出 `PrimaryStoreNotConfiguredError`），`loadActivePortfolioIds` 與 `loadPortfolioHoldings` 依設定走正式 `gcs` 或 `local` store，並維持 fail-closed 損毀偵測（`REMOTE_CORRUPT`／`LOCAL_CORRUPT`）。
   - `api/event-calendar.js` 與 `api/gemini-research.js` 下架過期靜態 `docs/gemini-research/`（2026-04-10）讀取（`/api/gemini-research` 保留路徑越界 403 檢查，合法路徑回 410 Retired 且零磁碟讀取）。
3. **Telegram 告警通道＋主機現況更正**：
   - `scripts/notify-alert.mjs` 新增 Telegram 通道（讀取 `TELEGRAM_BOT_TOKEN`、`TELEGRAM_CHAT_ID`，可選 `TELEGRAM_API_BASE`、`OPS_ALERT_DEDUPE_DIR`），不依賴個人 `GITHUB_TOKEN` PAT 即可送出告警與恢復通知（日誌遮罩 token，不硬寫預設 chat id）。
   - `docs/NOW.md` 更正唯一正式主機為 `mac-mini`，舊 GCP VM（`jcv-dev`、`jcv-code-dev`、`34.80.207.76`）與 `bigstock` 皆已停機。

### 10.2 前置檢查（Pre-flight）

換版前請 HA 在 `mac-mini` 確認以下項目（**只核對鍵名與路徑存在，不印出任何 secret 值**）：

1. **正式不可變 release 目錄與工具鏈**：
   - 確認依第 4～6 節封裝之 `/Volumes/JCV-Projects/runtime/portfolio-dashboard/releases/<TARGET_SHA>` 與固定 Node 工具鏈路徑正常（PD-1 直接以不可變 `releases/<sha>` 啟動，不維護 `current` symlink；照 [deploy/cd/MIGRATION.md](deploy/cd/MIGRATION.md) 遷移接上拉取式 CD 後改用 `current` symlink）。
2. **正式環境變數鍵名盤點**（以第 6 節 `local.jcv.pd-api` 實際載入的 `${DEPLOY_ENV_DIR}/.env.local` 為準，檔案權限須為 `0600`；若 ops CLI 告警腳本另由 `~/.config/jcv/portfolio-dashboard/portfolio-runtime.env` 讀取環境變數，亦同步核對 `TELEGRAM_BOT_TOKEN`／`TELEGRAM_CHAT_ID`）：
   - 必備基礎鍵：`NODE_ENV=production`、`CRON_SECRET`、`BRIDGE_INTERNAL_TOKEN`、`PORTFOLIO_AUTH_SECRET`、`ANTHROPIC_API_KEY`（或 `AI_API_KEY`）。
   - Telegram 告警鍵：`TELEGRAM_BOT_TOKEN`、`TELEGRAM_CHAT_ID`（可選 `OPS_ALERT_DEDUPE_DIR=/Volumes/JCV-Projects/runtime/portfolio-dashboard/state/alert-dedupe`）。
   - **所有啟用中的 `STORAGE_PRIMARY_*` 鍵必須明確設值**（`gcs` 或 `local`）：
     - 因 W2-4 起 `singleton-store` 在 `NODE_ENV=production` 下未設時會顯式 fail-closed（`STORAGE_PRIMARY_NOT_CONFIGURED`），上線前務必核對：
       - `STORAGE_PRIMARY_DAILY_EVENTS`
       - `STORAGE_PRIMARY_OPS_LAST_SUCCESS_PUBLIC`
       - `STORAGE_PRIMARY_OPS_LAST_SUCCESS_PRIVATE`
       - `STORAGE_PRIMARY_PORTFOLIO_HOLDINGS`
       - `STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS`
       - `STORAGE_PRIMARY_CLOSE_PRICE`
       - 其餘任何使用到的 `STORAGE_PRIMARY_*`（若走 `local` 須同時有 `STORAGE_LOCAL_DATA_DIR`；若走 `gcs` 須有 `GCS_BUCKET_PRIVATE`／`GCS_BUCKET_PUBLIC`／`GCS_PROJECT`）。
3. **非本人組合（如 `demoinsider`）切換離開 Vercel Blob 前強制資料核對**：
   - **切換門檻**：在停用或移除 `BLOB_READ_WRITE_TOKEN`／`PUB_BLOB_READ_WRITE_TOKEN` 前，必須先確認以下兩份資料已完整落於正式 store（`GCS_BUCKET_PRIVATE` 或 `STORAGE_LOCAL_DATA_DIR`）：
     - `portfolios/active.json`
     - `portfolios/demoinsider/holdings/latest.json`（以及任何其他非本人組合的 `holdings/latest.json` 與歷史 `snapshots/`）
   - 比對正式 store 與既有 Vercel Blob（或唯讀備份）的筆數、日期與 SHA256 一致，確認無遺漏或過期。

### 10.3 備份（Backup）

1. 記錄現行 release 路徑與 commit SHA（依第 4～6 節封存清單）。
2. 對現行正式資料目錄（`STORAGE_LOCAL_DATA_DIR` 與 GCS `portfolios/` prefix）建立時間戳冷備份，特別保留 `portfolios/active.json` 與 `portfolios/demoinsider/holdings/latest.json` 的唯讀冷備份複本，直到連續完成自然驗收窗。
3. 備份現有環境設定與 launchd plist（不印出 secret 內容）。

### 10.4 換版步驟（Rollout）

1. 先確認第 10.2 節的 `${DEPLOY_ENV_DIR}/.env.local`（`0600`）已具備全部 `STORAGE_PRIMARY_*` 鍵與 `TELEGRAM_BOT_TOKEN`／`TELEGRAM_CHAT_ID`（若 ops CLI 告警腳本另有獨立 env 檔亦同步補齊），並完成 `demoinsider` 正式 store 資料核對與第 10.3 節冷備份。
2. 待本 PR 審核並由本人核准合併至 `main` 後，依第 4～6 節的 PD-1 不可變 release 流程打包並 `bootstrap` 啟動 `local.jcv.pd-api`（因環境變數已於步驟 1 就緒，啟動即帶齊設定，無切換空窗）。
3. 確認新啟動之 `local.jcv.pd-api` 已依第 6.3 節健康檢查回傳目標 `TARGET_SHA` 與 `ok: true`；若後續僅調整 `${DEPLOY_ENV_DIR}/.env.local`，再執行 `launchctl kickstart -k gui/$(id -u)/local.jcv.pd-api`。

### 10.5 健康驗證（Health Verification）

1. **API 健康檢查**：
   - `GET /healthz` 回傳 `200`，`gitCommit` 與目標 release 一致。
   - `GET /api/gemini-research`（帶內部授權）回傳 `410` 且 `retired: true`。
2. **去 Blob / 無 `GITHUB_TOKEN` 隔離驗證**（於 `NODE_ENV=production`、不帶 `BLOB_READ_WRITE_TOKEN`／`PUB_BLOB_READ_WRITE_TOKEN`／`GITHUB_TOKEN`）：
   - 觸發 `POST /api/cron/collect-daily-events`：回傳 `200`，`geminiCount: 0`，正式 store 的 `daily-events/latest.json` 與 `last-success-collect-daily-events.json` 成功寫入。
   - 觸發 `POST /api/cron/snapshot-portfolios`（涵蓋 `me` 與 `demoinsider`）：回傳 `200`，正式 store 出現當日 `me` 與 `demoinsider` 快照且 `last-success-snapshot-portfolios.json` 更新。
   - 驗證未設定某個 `STORAGE_PRIMARY_*` 的 singleton store 在 `NODE_ENV=production` 會回報 `STORAGE_PRIMARY_NOT_CONFIGURED`（fail-closed），不會靜默打 Vercel。
3. **Telegram 告警驗證**：
   - 執行一次受控測試告警（不帶 `GITHUB_TOKEN`），確認 `scripts/notify-alert.mjs` 成功透過 `TELEGRAM_BOT_TOKEN`＋`TELEGRAM_CHAT_ID` 送達手機端（或在無外網測試環境對本機假 Telegram server 驗證回傳 `{ ok: true, channel: 'telegram' }`）。

### 10.6 回退步驟（Rollback）

若上線後出現異常（例如漏設某個 `STORAGE_PRIMARY_*`、非本人組合持倉缺漏、或 API 回傳 500）：

1. 依第 8 節切回前一個不可變 `releases/<PREV_SHA>`（或還原第 6.1 節封存之 `local.jcv.pd-api` plist）。
2. 若因資料尚未完全搬遷導致 `demoinsider` 讀不到最新持倉：先暫時還原冷備份至正式 store（或短期切回原環境設定與讀取模式並保留冷備份）。
3. 重啟 `local.jcv.pd-api` 並重驗 `/healthz` 與受影響端點回復正常。

### 10.7 自然驗收窗（Natural Soak Window）

- **觀察期**：上線後連續 **3 個交易日**。
- **驗收條件**：
  1. `local.jcv.pd-api` 日誌無 `STORAGE_PRIMARY_NOT_CONFIGURED`、無未預期 `500`、無任何殘留讀取 `docs/gemini-research/` 或 Vercel Blob token 報錯。
  2. `collect-daily-events`、`snapshot-portfolios`（含 `me` 與 `demoinsider`）與 AI 分析功能於 `NODE_ENV=production` 下皆正常使用正式 API key 與正式 store。
  3. 至少確認一次實際或排程健康告警能於無 `GITHUB_TOKEN` 狀態下由 Telegram 通道送達。
  4. 觀察期滿確認無誤後，才可正式評估撤除舊 Vercel Blob token 與 `package.json` 中的 `@vercel/blob` 相依。

### 10.8 待本人決定：原 GCP VM 23 支每日排程復活清單

> 舊 GCP VM（`jcv-dev`）已停機，目前 `mac-mini` 上 **尚未建立** 以下 23 支排程。本 PR 不新增任何 `launchd` plist；請本人逐項確認要在 `mac-mini` 復活或正式退役的項目後，再另開工單建立對應 `launchd` 設定（來源：`deploy/install-cron-systemd.sh` 與 `deploy/systemd/*.timer`）。

#### 10.8.1 核心每日／每週排程（18 支）

| #   | 原 unit 名稱                                    | 原排程時間（`OnCalendar`）                 | 用途說明                          | 建議去留（供拍板）                                               |
| --- | ----------------------------------------------- | ------------------------------------------ | --------------------------------- | ---------------------------------------------------------------- |
| 1   | `jcv-collect-close`                             | 週一至五 `14:00 UTC`（台北 `22:00`）       | 盤後收盤價蒐集（Shioaji 唯讀）    | **建議復活**（`snapshot-portfolios` 等下游依賴）                 |
| 2   | `jcv-collect-chips`                             | 週一至五 `14:00 UTC`（台北 `22:00`）       | 三大法人／融資融券籌碼蒐集        | **建議復活**                                                     |
| 3   | `jcv-chips-correctness-gate`                    | 週一至五 `14:30 UTC`（台北 `22:30`）       | 籌碼正確性驗證 gate               | **建議復活**（隨 `collect-chips`）                               |
| 4   | `jcv-collect-target-prices`                     | 週一至五 `09:30 UTC`（台北 `17:30`）       | 目標價蒐集                        | **建議復活**                                                     |
| 5   | `jcv-collect-news`                              | 週一至五 `10:00 UTC`（台北 `18:00`）       | 個股與市場新聞蒐集                | **建議復活**                                                     |
| 6   | `jcv-collect-daily-events`                      | 週一至五 `08:00 UTC`（台北 `16:00`）       | 每日事件行事曆快照                | **建議復活**                                                     |
| 7   | `jcv-compute-valuations`                        | 每日 `22:00 UTC`（台北 `06:00`）           | 每日估值計算（PER/PBR/殖利率）    | **建議復活**                                                     |
| 8   | `jcv-confirm-daily-report`                      | 週一至五 `13:30 UTC`（台北 `21:30`）       | 收盤分析前置資料確認              | **建議復活**（`generate-daily-analysis` 前置）                   |
| 9   | `jcv-generate-daily-analysis`                   | 週一至五 `14:30 Asia/Taipei`               | 每日盤後 AI 分析產出              | **建議復活**                                                     |
| 10  | `jcv-daily-snapshot`                            | 每日 `03:00 Asia/Taipei`                   | 每日投組／策略狀態快照與清理      | **建議復活**                                                     |
| 11  | `jcv-holdings-price-index`                      | 每日 `03:30 Asia/Taipei`                   | 持倉價格指數（HPI）計算           | **建議復活**                                                     |
| 12  | `jcv-benchmark-lane-verify`                     | 每日 `04:30 Asia/Taipei`                   | 大盤報酬基準線驗證                | **建議復活**（HPI promote 前置）                                 |
| 13  | `jcv-collect-corporate-action-preannouncements` | 週一至五 `07:30 Asia/Taipei`               | 除權息／減資等公司行動預告歸檔    | **建議復活**                                                     |
| 14  | `jcv-morning-note`                              | 週一至五 `08:30 Asia/Taipei`               | 開盤前晨報產出                    | **建議復活**                                                     |
| 15  | `jcv-finmind-health`                            | 每日 `06:00 Asia/Taipei`                   | FinMind API 配額與健康檢查        | **建議復活**                                                     |
| 16  | `jcv-server-health`                             | 每日 `02:00 Asia/Taipei`                   | 每日系統健康報告（改接 Telegram） | **建議復活**（改以 `mac-mini` 為目標）                           |
| 17  | `jcv-deep-scan`                                 | 週一 `02:30 Asia/Taipei`                   | 每週系統深度健康掃描              | **視需求復活**（或併入定期巡檢）                                 |
| 18  | `jcv-podcast-snapshot`                          | 週一 `16:40`、週二至五 `16:00 Asia/Taipei` | Podcast 用投組快照                | **視 Podcast 整併決定**（需確認與 `jcv-podcast` 正式線是否重複） |

#### 10.8.2 FinMind 日快取預熱排程（5 支）

| #   | 原 unit 名稱                             | 原排程時間（`OnCalendar`）   | 用途說明                            | 建議去留（供拍板） |
| --- | ---------------------------------------- | ---------------------------- | ----------------------------------- | ------------------ |
| 19  | `jcv-warm-finmind-dataset@price`         | 週一至五 `15:30 Asia/Taipei` | 預熱 FinMind `price` 日快取         | **建議復活**       |
| 20  | `jcv-warm-finmind-dataset@institutional` | 週一至五 `16:30 Asia/Taipei` | 預熱 FinMind `institutional` 日快取 | **建議復活**       |
| 21  | `jcv-warm-finmind-dataset@shareholding`  | 週一至五 `16:30 Asia/Taipei` | 預熱 FinMind `shareholding` 日快取  | **建議復活**       |
| 22  | `jcv-warm-finmind-dataset@valuation`     | 週一至五 `18:00 Asia/Taipei` | 預熱 FinMind `valuation` 日快取     | **建議復活**       |
| 23  | `jcv-warm-finmind-dataset@margin`        | 週一至五 `21:00 Asia/Taipei` | 預熱 FinMind `margin` 日快取        | **建議復活**       |

> 註：原 `deploy/install-cron-systemd.sh` 另有 1 支僅由 `OnFailure=` 觸發的樣板 `jcv-unit-failure-alert@.service`（非計時器）；若在 `mac-mini` 復活排程，建議於各排程 wrapper 失敗時統一呼叫已支援 Telegram 的 `scripts/notify-alert.mjs`（或 `scripts/notify-unit-failure.mjs`）。
