# PD 拉取式 CD 上線遷移操作卡（CD-5e）

最後更新：2026-12-11
狀態：待由 asst-pd 執行、t8 協助，須先有本人同意（先於 mac-mini 隔離環境完成同機排練，備妥收據經 HA 轉本人同意後，再於盤外時段動正式機；本文件 PR 本身**不執行**任何正式機操作、不安裝 plist、不修改 `registry.json`）。
執行工具：[pd-migrate.py](pd-migrate.py)（`/usr/bin/python3 -IB`，只用標準庫）｜關聯方案：[README.md](README.md)｜3002 契約：[local-preview-3002.md](../../docs/runbooks/local-preview-3002.md)

---

## 0. 前置條件與操作邊界

- **執行者**：由 asst-pd 執行、t8 協助，須先有本人同意（先於 mac-mini 隔離環境完成 §0.2 同機排練，備妥收據經 HA 轉本人同意後再動正式機）。
- **先決條件**：
  1. 本票（CD-5e）已合併至 `qw2811569/portfolio-dashboard` 的 `main`，且目標公開 SHA 的 CI（`verify-local`、`backlog-tracker`）全綠。
  2. `local.jcv.cd-puller.plist` 已就緒或正在獨立導入（不由本操作卡修改）；`/Volumes/JCV-Projects/runtime/_cd/registry.json` 內 PD 維持 `"enabled": false`。
  3. 私有覆蓋檔 `~/.config/jcv/portfolio-dashboard/private-overlay.json` 已由 HA 放妥且權限為 `0600`（**禁止印出其內容或憑證**）。
- **操作時段**：避開 PD 盤中窗（平日 08:15–13:45）及 Podcast 放料窗，於盤外時段操作。
- **統一守門（由 `pd-migrate.py` 集中執行）**：
  - `PD_MIG_*` 全不設＝**正式模式**，必須明確加傳 `--i-have-owner-consent` 才會執行；8 核心變數全設＝**排練模式**（免 `--i-have-owner-consent`）；只設一部分立即中止。
  - 排練模式下**所有**可寫／狀態路徑（含 `--backup-dir` 與 `.latest` 解出的路徑）都會比對全部正式根（正式 RT、`_cd`、`jcv-ops`、`~/Library/LaunchAgents`、`~/Library/Logs/pd-cd-migration-backups`、`~/.config/jcv`），且 `--backup-dir` 必須位於 `$PD_MIG_RT` 或排練備份根目錄內；唯二只讀例外為 `PD_MIG_TOOLCHAIN_BIN` 與 `PD_MIG_CD_PULLER_DIR`。埠號先轉 ASCII 整數再比對並寫回正規化值（`03000`、`003002` 等價為正式埠即拒）；正式模式亦禁止 `--backup-dir`／`.latest` 指到排練目錄。
  - 預設使用替身 `launchctl`，僅當**同時**設 `PD_MIG_REHEARSAL_REAL_LAUNCHCTL=1`、兩支 label 皆以 `.rehearsal` 結尾且 `PD_MIG_LAUNCH_AGENTS_DIR` 不在 `~/Library/LaunchAgents` 時，才允許以真的 `/bin/launchctl` 排練。
  - 每個子命令開頭皆印 `[pd-migrate] mode=... RT=... API_PORT=... WEB_PORT=...`，先驗證前置條件（含收據 `mode` 吻合目前模式與磁碟狀態）再動作，並寫入 `0600` 收據 JSON（不含任何環境變數值或憑證）至備份目錄。

### 0.1 環境變數表

| 變數名稱                                                  | 層級     | 正式預設值                                                    | 隔離排練說明                                                      |
| --------------------------------------------------------- | -------- | ------------------------------------------------------------- | ----------------------------------------------------------------- |
| `PD_MIG_RT`                                               | 核心 1/8 | `/Volumes/JCV-Projects/runtime/portfolio-dashboard`           | 隔離 runtime 根目錄                                               |
| `PD_MIG_CD_ROOT`                                          | 核心 2/8 | `/Volumes/JCV-Projects/runtime/_cd`                           | 隔離 `_cd` 根目錄                                                 |
| `PD_MIG_LAUNCH_AGENTS_DIR`                                | 核心 3/8 | `$HOME/Library/LaunchAgents`                                  | 隔離 plist 目錄（用真 launchctl 時須在內碟，不可放 noowners SSD） |
| `PD_MIG_API_LABEL`                                        | 核心 4/8 | `local.jcv.pd-api`                                            | 排練用 label（如 `local.jcv.pd-api.rehearsal`）                   |
| `PD_MIG_WEB_LABEL`                                        | 核心 5/8 | `com.portfolio.local-server`                                  | 排練用 label（如 `com.portfolio.local-server.rehearsal`）         |
| `PD_MIG_API_PORT`                                         | 核心 6/8 | `3000`                                                        | 自選空埠（不得為 `3000`/`3002`）                                  |
| `PD_MIG_WEB_PORT`                                         | 核心 7/8 | `3002`                                                        | 自選空埠（不得為 `3000`/`3002`/同 `API_PORT`）                    |
| `PD_MIG_LAUNCHCTL_BIN`                                    | 核心 8/8 | `/bin/launchctl`                                              | 替身 `launchctl`（真 launchctl 須符合 3 條件）                    |
| `PD_MIG_BACKUP_BASE`                                      | 選用     | `$HOME/Library/Logs/pd-cd-migration-backups`                  | 排練預設落入 `$PD_MIG_RT/migration-backups`                       |
| `PD_MIG_OVERLAY_FILE`                                     | 選用     | `$HOME/.config/jcv/portfolio-dashboard/private-overlay.json`  | 排練預設落入 `$PD_MIG_RT/private-overlay.json`                    |
| `PD_MIG_MIRROR_URL`                                       | 選用     | `https://github.com/qw2811569/portfolio-dashboard.git`        | 離線可改指本機 bare repo                                          |
| `PD_MIG_LAUNCHD_DOMAIN`                                   | 選用     | `gui/$(id -u)`                                                | launchd domain                                                    |
| `PD_MIG_WEB_HOST`                                         | 選用     | 空字串（正式保留 `::` 雙棧，不加 `--host`）                   | 排練須設 `127.0.0.1`（測試站不得綁萬用位址）                      |
| `PD_MIG_TOOLCHAIN_BIN`                                    | 選用     | `/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin` | Node/npm 工具鏈目錄                                               |
| `PD_MIG_CD_PULLER_DIR`                                    | 選用     | `/Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current`     | 只讀 `cd-puller` 目錄                                             |
| `PD_MIG_DEPLOY_ENV_DIR` / `PD_MIG_STORAGE_LOCAL_DATA_DIR` | 選用     | 沿用原 API plist                                              | 排練下 `plists` 強制兩者皆必須在 `$PD_MIG_RT` 內                  |

### 0.2 同機排練（動正式機前必跑）

1. 在**任何 git 版本庫之外**的 SSD 暫存資料夾（例如 `/Volumes/JCV-Projects/tmp/pd-cd-rehearsal/`；`build-pd-release.mjs` 會拒絕落在 git 版本庫內的路徑，故不可使用 `.tmp/`）備妥：兩支初始 plist（`DEPLOY_ENV_DIR` 與 `STORAGE_LOCAL_DATA_DIR` 必須在 `$PD_MIG_RT` 內）、`$PD_MIG_CD_ROOT/registry.json`（`enabled: false`）、測試用 `0600` `$PD_MIG_RT/private-overlay.json` 與替身 `$PD_MIG_LAUNCHCTL_BIN`（或由 `asst-pd` 符合 3 條件以真 `launchctl` 跑）。
   - 若使用真 `/bin/launchctl`，`PD_MIG_LAUNCH_AGENTS_DIR` **必須位在內碟**（例如 `/tmp/pd-cd-rehearsal-launchagents`，且不在 `~/Library/LaunchAgents` 內）：外接 SSD 掛載為 `noowners`，launchd 會以 `bad ownership/permissions` 拒絕載入。
   - 排練的 Web **必須設 `PD_MIG_WEB_HOST=127.0.0.1`**（測試站不得綁萬用位址）。
2. 拉起舊版排練服務並匯出全部 8 個核心變數（加上 `PD_MIG_WEB_HOST=127.0.0.1`）後，依序跑完 **§1 → §7（含退回）**（排練免加 `--i-have-owner-consent`）。
3. 確認收據與退回無誤並停掉排練程序；動正式機前務必清空所有 `PD_MIG_*`（`env | grep '^PD_MIG_'` 為空），再於正式指令加上 `--i-have-owner-consent`。

---

## 1. 封存現行 plist、舊版 release 與現狀紀錄

- **前置條件**：現行兩支 plist 存在且 `Label` 符合（未指向 `current`）、overlay 檔為 `0600`、`http://127.0.0.1:$API_PORT/healthz` 回 200 且系統四方一致（舊 release 位於 `$RT/releases/` 下、目錄名等於 `gitCommit`、API 與 Web plist 皆指向同一 release）；若 `$RT/archive/<OLD_SHA>` 已存在且內容一致則沿用（`archive_reused: true`），不一致立即中止不覆寫。
- **指令**：`/usr/bin/python3 -IB deploy/cd/pd-migrate.py backup --i-have-owner-consent`
- **預期結果**：印出 `BACKUP_DIR=...` 與 `OLD_SHA=...`，並寫入 `receipt-backup.json`；失敗立即停在本步，無任何新 release 被建立。

## 2. 建立／更新 bare mirror 與 npm 快取預熱

- **前置條件**：公開庫連線或本機 bare repo 可達；若 `cd.lock` 被 `cd-puller` 佔用則立即中止。`mirror` 以 `cd_puller.ensure_bare_mirror_and_fetch`（`token=""`、不讀憑證）與 `git cat-file -e` 驗證 `<SHA_V1>`；`warm-cache` 以 `git archive` 預熱共用 `npm-cache`。
- **指令**：
  1. `/usr/bin/python3 -IB deploy/cd/pd-migrate.py mirror --sha <SHA_V1> --i-have-owner-consent`
  2. `/usr/bin/python3 -IB deploy/cd/pd-migrate.py warm-cache --sha <SHA_V1> --i-have-owner-consent`
- **預期結果**：輸出 `{"ok": true, ...}` 與 `receipt-mirror.json`、`receipt-warm-cache.json`；若失敗（例 SHA 不存在），停在原地不影響線上舊服務。

## 3. 打包首版 release 並切換 `current` symlink

- **前置條件**：mirror 內含 `<SHA_V1>`、`releases/<SHA_V1>` 不存在；`link` 必須先通過 `build-pd-release.mjs --verify` 與 `cd_puller.verify_sha256sums` 才原子切換 `current`。
- **指令**：
  1. `/usr/bin/python3 -IB deploy/cd/pd-migrate.py build --sha <SHA_V1> --i-have-owner-consent`
  2. `/usr/bin/python3 -IB deploy/cd/pd-migrate.py link --sha <SHA_V1> --i-have-owner-consent`
- **預期結果**：`build` 完成打包與驗證；若 `--verify` 或 `verify_sha256sums` 失敗，會將本次產物改名移至 `$RT/archive/<sha>.failed-<時間>` 並印出位置，排除原因後可直接重跑 `build`。`link` 印出 `$RT/releases/<SHA_V1>` 並寫入 `receipt-link.json`。失敗時服務仍跑舊目錄，直接排查即可。

## 4. 兩支 plist 改指 `current` 並重載

> **為何一併移除三個鍵**：`resolveRuntimeReleaseIdentity` 會比對 `APP_BUILD_SHA`／`GIT_SHA` 與 `.jcv-release-manifest.json.targetSha`，以及 `APP_OVERLAY_DIGEST` 與 `overlayDigest`；殘留任一舊值都會導致換版後 mismatch 拒啟。腳本亦保留／補上 `LOAD_LOCAL_DOTENV=1`，並寫入 `PORT`。

- **前置條件**：`plists` 需有 `registry.json` 中 PD 為停用（`enabled: false`）、`current` symlink 與 §1 的 `receipt-backup.json`／`.plist.before`（保留原 plist 檔案權限，排練另強制 `DEPLOY_ENV_DIR`／`STORAGE_LOCAL_DATA_DIR` 與 log 路徑在 `$PD_MIG_RT` 內）；`reload` 需有 `receipt-plists.json`、`current` 指向 `<SHA_V1>`、兩支 plist `Label` 符合，且正式模式會檢查 `cd_puller.evaluate_blackout` 禁止窗。重跑 `reload` 動作前會作廢自身與所有下游收據。
- **指令**：
  1. `/usr/bin/python3 -IB deploy/cd/pd-migrate.py plists --i-have-owner-consent`
  2. `/usr/bin/python3 -IB deploy/cd/pd-migrate.py reload --sha <SHA_V1> --i-have-owner-consent`
- **PD-31 轉接設定**：3002 的 `/api` 轉接設定放在 Web plist 的 `EnvironmentVariables`（`PD_PREVIEW_HTPASSWD_FILE`、`PD_PREVIEW_PROXY_SECRET_FILE`、`PD_PREVIEW_API_UPSTREAM`）；`plists` 原樣保留兩個檔案路徑（不讀內容），`PD_PREVIEW_API_UPSTREAM` 改為 `http://127.0.0.1:<PD_MIG_API_PORT>`。若轉接設定寫在 `ProgramArguments`、只設一部分、空值或相對路徑即中止；排練模式下兩個路徑都必須在 `$PD_MIG_RT` 內。設定走環境變數的原因：回退到 PD-31 以前的 release 時，舊 server 會忽略環境變數、退回純靜態，而不是因未知參數拒啟。
- **PD-31 `reload` 驗收**：目標 release 有 3002 轉接功能時，`reload` 必須帶 `--web-probe-auth-file <絕對路徑>`（單行 `帳號:密碼`、`0600`；排練模式須實際位於 `$PD_MIG_RT` 內；內容不印出、不寫收據，用完即可刪）。停舊服務前：檢查這個檔，並用目標 release 的 `scripts/local-preview-server.mjs check-auth` 與 Web plist 的生效設定檢查帳密檔／密鑰檔；Web plist 沒有轉接設定、檔案讀不到或雜湊格式不支援都中止，舊服務照跑。啟動後：匿名 `POST /api/session/bootstrap` 經 3002 須回 401，再帶 Basic 身分經 3002 `GET /healthz` 須回 200 且 `gitCommit` 等於目標 SHA（上游接對、版本對），帶身分 `POST /api/session/bootstrap` 須回 200 `{"ok":true}`（代理密鑰與帳號對得上 API），全部通過才寫 `receipt-reload.json`。這些探測不經環境 HTTP proxy、不跟隨重新導向，也不寫任何資料（bootstrap 回的 cookie 直接丟棄）。回退到沒有轉接功能的舊版時不需要這個檔，只做原本的靜態檢查。排練守門與 3002 server 讀轉接設定都用原始字串（不去頭尾空白），兩邊看到的是同一個路徑。
- **預期結果**：`plists` 通過 plist 驗證；`reload` 完成 `bootout` 等待、重新 `bootstrap` 並通過 `pd-cd.mjs healthcheck`（印出 `"ok":true`）。**若 `reload` 失敗，立即依 §7 執行 `restore` 退回。**

## 5. `state.json` 雙寫基準

- **前置條件**：`current` 指向 `<SHA_V1>` 且 `receipt-reload.json` 通過；取不到 `cd.lock` 立即中止、不改寫（保留別庫內容）。
- **指令**：`/usr/bin/python3 -IB deploy/cd/pd-migrate.py seed-state --sha <SHA_V1> --i-have-owner-consent`
- **預期結果**：雙寫 `repos["qw2811569/portfolio-dashboard"].last_completed_sha` 與 `components["pd-web"].current_sha` 後回讀核對，並通過 `pd-cd.mjs preflight`。失敗時線上仍為乾淨 `V1`，依錯誤排除重跑或視情況退回 §7。

## 6. 正式機自動還原演練與開通 `registry.json`

- **前置條件**：演練期間 `registry.json` 維持 `"enabled": false`；`<SHA_V2>` 選已含 `pd-cd.mjs` 且 CI 綠燈的較早 `main` commit（若不在 mirror 先以 `mirror --sha <SHA_V2>` 補抓）；正式模式 `drill-switch` 前會檢查禁止窗。每一步皆檢查前一步同模式收據，且 `drill-switch`、`drill-reject`、`rollback-to`、`verify`、`archive-release` 動作前會作廢自身與所有下游收據（重跑失敗時舊 `ok` 收據不會放行下一步）。**第 7～8 步由 t8 執行，前提是 asst-pd 已在 HA-inbox 寫「PD 可開」。**
- **指令**：
  1. `/usr/bin/python3 -IB deploy/cd/pd-migrate.py build --sha <SHA_V2> --check-registry-disabled --i-have-owner-consent`
  2. `/usr/bin/python3 -IB deploy/cd/pd-migrate.py drill-switch --sha <SHA_V2> --i-have-owner-consent`
  3. `/usr/bin/python3 -IB deploy/cd/pd-migrate.py drill-reject --sha <SHA_V1> --i-have-owner-consent`
  4. `/usr/bin/python3 -IB deploy/cd/pd-migrate.py rollback-to --sha <SHA_V1> --i-have-owner-consent`
  5. `/usr/bin/python3 -IB deploy/cd/pd-migrate.py verify --sha <SHA_V1> --i-have-owner-consent`
  6. `/usr/bin/python3 -IB deploy/cd/pd-migrate.py archive-release --sha <SHA_V2> --i-have-owner-consent`
  7. **（t8 執行；須見 HA-inbox「PD 可開」）** `/usr/bin/python3 -IB deploy/cd/pd-migrate.py registry --enable --i-have-owner-consent`
  8. **（t8 執行；須見 HA-inbox「PD 可開」）** `/usr/bin/python3 -IB deploy/cd/pd-migrate.py dry-run --i-have-owner-consent`
- **預期結果**：`drill-reject` 會先確認線上現行版通過 `healthcheck`，再驗證目標不符失敗的原因確為 SHA／release 不符（缺檔、參數錯或服務未起皆拒收）並印出 `EXPECTED_HEALTHCHECK_REJECTED_OK`；`verify` 確認 `/healthz`、`/release-manifest.json` 與兩服務 PID 變更且等待 60 秒後仍 `running` 未再變動；`archive-release` 會先確認 `verify` 與 `drill-switch` 收據（且 `--sha` 等於 `drill-switch` 版本）與 `registry.json` 停用，若 `archive/<V2>` 已存在且內容完全一致（`archive_identical: true`）或符合同 SHA 重建等價（兩側皆通過 `verify_sha256sums`、兩份 `.jcv-release-manifest.json` 的 `targetSha` 皆等於 `--sha`、差異僅限 `.jcv-release-manifest.json`／`dist/release-manifest.json` 的 `builtAt`／`runId` 與 `SHA256SUMS` 對應兩行，記為 `archive_identical: false`），則保留既有 `archive/<V2>` 並將 `releases/<V2>` 移至 `archive/<V2>.rearchived-<時間>`，任何其他差異皆立即中止；`registry --enable` 強制確認 `verify` 收據存在、`V2` 已移至 `archive/`，且線上 `current`、兩支 plist、`/healthz` 與 `state.json` 皆指向該 `verify` SHA；`dry-run` 須確認報告含 PD 且狀態為 `"NO_CHANGE"`（遇 `WOULD_DEPLOY` 或缺 PD 皆中止）。**第 1～5 步任一步失敗皆停下並依 §7 退回；第 6～8 步失敗則 `registry --disable` 後排查。**
- **封存後若重跑 `reload` 或執行過 `restore` 如何重新演練**：
  - **重跑 `reload` 後**：下游收據已自動作廢；完成 `reload` 後接 `seed-state` →（若無 `releases/<SHA_V2>` 則重跑 `build --sha <SHA_V2> --check-registry-disabled` 或由 `archive/<SHA_V2>` 備妥）→ `drill-switch` → `drill-reject` → `rollback-to` → `verify` → `archive-release`。
  - **執行過 `restore` 後**：須從 §1 `backup` → §3 `link` → §4 `plists`、`reload` → §5 `seed-state` → §6 演練重新開始。若新產出的 `<SHA_V2>` 與既有 `archive/<SHA_V2>` 內容完全一致或僅差同一 SHA 重建的 `builtAt`／`runId` 及其 manifest 雜湊行，`archive-release` 會保留既有封存並將新目錄移至帶時間戳名稱，不需手動搬回目錄。

---

## 7. 緊急退回步驟

- **前置條件**：不受禁止窗限制；任何寫入與 `launchctl` 動作前會先核對 `--old-sha` 等於 `receipt-backup.json` 的 `old_sha` 且兩份 `.plist.before` 皆指向該版。若 `registry.json` 中 PD 已是 `false` 則免拿 `cd.lock`，否則最多等 `--lock-wait-sec`（預設 `120`）；若 `registry.json` 可解析則即使加上 `--skip-registry-update` 仍會照常停用 PD（找不到 PD 項目照舊中止），只有檔案不存在、無法解析或格式損壞（符號連結一律拒絕）且在本人或操作者確認 `cd-puller` 已停用後加 `--skip-registry-update` 時才略過，並於 `receipt-restore.json` 記錄實際是否略過。接著保留 `receipt-backup.json` 並作廢下游收據；若 `releases/<OLD_SHA>` 與 `archive/<OLD_SHA>` 同在先核對樹一致（遇差異可加 `--quarantine-drifted-release` 移往 `archive/` 後還原），寫回 `.plist.before` 後以 `--bootout-timeout-sec`（預設 `30`）等卸載，並以 `--ready-timeout-sec`（預設 `90`，容納 `ThrottleInterval=30` 重啟）等 `/healthz` 回傳 `OLD_SHA`（可安全重跑）。
- **指令**：`/usr/bin/python3 -IB deploy/cd/pd-migrate.py restore --backup-dir <BACKUP_DIR> --old-sha <OLD_SHA> --i-have-owner-consent`（選用旗標：`--quarantine-drifted-release`、`--skip-registry-update`、`--bootout-timeout-sec`、`--ready-timeout-sec`）
- **預期結果**：印出 `{"ok": true, "step": "restore", ...}`，兩支服務恢復為遷移前舊版 release 與 plist。
