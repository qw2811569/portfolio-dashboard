# PD 接 mac-mini 拉取式 CD（CD-5）：契約與排程方案

狀態：**只有契約與方案，尚未啟用**。`deploy/cd.json` 合併後，registry 裡 PD 仍是 `enabled: false`；在第 4 節的前置條件全部完成、而且本人核准第 2 節的新排程之前，CD 不會動 PD 正式機。

通用部署器（cd-puller）的程式與操作卡在 jcv-ops：`macmini/cd-puller/`（`cd_puller.py`、`validate_contract.py`、`DEPLOY.md`）。本文件只寫 PD 這一側。

## 1. 換版流程（`deploy/cd.json` 的 `pd-web` 元件）

前端（3002）和 API 共用同一個不可變 release 目錄，所以只有一個元件 `pd-web`：

| 階段            | 做什麼                                                                                                                                                                      |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| preflight       | 正式根現況必須等於 CD 上一次完成的 SHA（`current` 指向 `releases/<prev_sha>`），不符就拒絕換版、不蓋掉人工改動                                                              |
| prepare_release | 在 cd-puller 匯出的乾淨原始碼上 `npm ci --ignore-scripts`，再跑既有的 `scripts/build-pd-release.mjs`（套私有覆蓋層、`npm run build`、`npm ci --omit=dev`），最後 `--verify` |
| activate        | 原子切換 `current` symlink 到新 release，再 `launchctl kickstart -k` 重啟 `local.jcv.pd-api` 與 `com.portfolio.local-server`                                                |
| healthcheck     | `/healthz` 的 `gitCommit` 等於本次 SHA、`releasePath` 解析後等於新 release；3002 回的 `index.html` 與一個主要 asset 雜湊等於新 release 的 `dist/`                           |
| rollback        | `current` 切回前一版並重啟兩個服務                                                                                                                                          |

- `path_filters` 只列會進正式 release 的路徑，包含 `deploy/cd/pd-cd.mjs`（它會打包進 release）；只改 `docs/`、`tests/`、`deploy/cd/README.md` 等不會觸發換版（cd-puller 回 `NO_MATCHING_COMPONENTS`）。
- `manual_gate_paths`：這幾條有改動，CD 就停下來等人（`approve-gate`），其他改動一律自動換。多列一條就多一種會卡住的合併，所以只留真的要人動手的：
  - `deploy/cd.json`、`deploy/cd/pd-cd.mjs`：換版的規則，以及判斷健檢過不過、怎麼退回的程式。
  - `config/launchd/**`、`scripts/cron/schedule.mjs`：排程。改了要人去裝 plist，CD 不會裝。
  - `deploy/cd/manual/**`：這次換版要人做事才算完成（搬資料、第一次啟用）。在這個資料夾放一份說明，寫清楚換版前後要跑哪幾行、怎麼算過、怎麼退回。平常這個資料夾不存在，做完的下一次合併把那份刪掉（那次也會停一下）。
  - cd-puller 先判人工閘門、再判 `path_filters`，所以不列整個 `deploy/cd/`（不然改這份 README 也會卡住換版）。
- `required_checks`：`verify-local`（CI）與 `backlog-tracker`（main push）。這兩個是 main 合併 commit 上實際出現的 check 名稱（以 `cb2d3127` 核對）。
- `keep_releases: 10`：一個 release 約 139 MB（見第 3 節），保留 10 個約 1.4 GB。接上 CD 時正式機已有 13 個，先留 10 個，第一次自動換版才不會一口氣刪掉十個；要再縮等本人看過清單。

## 2. 新排程：獨立 LaunchAgent `local.jcv.cd-puller`（需本人核准）

PD 的換版要在 prepare 階段打包前端，不適合繼續掛在 `com.jiucai.mac-disk-watch` 的試點 wrapper 上：試點每輪只給 240 秒，而且會拉長 `prod_watch` 的巡檢間隔。所以改用 jcv-ops `DEPLOY.md` 第六節的方案 B，獨立一支 LaunchAgent。

| 項目           | 方案                                                                                                                                                                                                                                               |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 新增 plist     | `~/Library/LaunchAgents/local.jcv.cd-puller.plist`（以 jcv-ops `macmini/cd-puller/local.jcv.cd-puller.plist.draft` 為底），全機共用一支，五個 repo 都由它換版                                                                                      |
| 多久跑一次     | `StartInterval` 900 秒（每 15 分鐘），`RunAtLoad` false                                                                                                                                                                                            |
| 每輪時間上限   | `--budget-sec 1200`，跟 PD 元件的 `budget_sec` 一樣；引擎取兩個裡小的那個，所以要一起改                                                                                                                                                            |
| 優先權         | `Nice` 5、`LowPriorityIO` true                                                                                                                                                                                                                     |
| 相對草稿的增補 | `EnvironmentVariables` 加 `npm_config_cache=/Volumes/JCV-Projects/runtime/_cd/npm-cache`（npm 快取放 SSD，不放內碟 `~/.npm`）；`PATH` 前面加 `/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin`（`npm` 的 shebang 要找得到固定版 node） |
| 退場           | `com.jiucai.mac-disk-watch` 退回只跑 `prod_watch.py`（jcv-ops `DEPLOY.md` 第七節的回退步驟），試點 wrapper 停用；並把 `local.jcv.cd-puller` 加進 `prod-watch` 的監看清單                                                                           |
| 切換時機       | 現行試點 `--dry-run` 觀察窗（至 12/11 09:10）結束、通過 48 小時標準之後                                                                                                                                                                            |

### 為什麼是 1200 秒

外接碟閒的時候，`npm ci` 加建置加驗證約 3 到 4 分鐘；碟忙的時候，2026-12 幾次手動備版量到 269 到 765 秒。480 秒在碟忙時不夠，所以拉到 1200 秒。

cd-puller 也拿這個數字當「離下一個禁止窗還有多久就不開工」，所以每個禁止窗前 20 分鐘不會開始換版。引擎原本內建的每小時 :02–:08、:32–:38 禁止窗，這次在 jcv-ops 一起拿掉（留著的話兩個窗之間只有 24 分鐘，1200 秒幾乎找不到空檔）。

### PD 可換版的時段

契約裡的禁止窗只留重啟真的會出事的時段：

| 時段                  | 為什麼                                                                      |
| --------------------- | --------------------------------------------------------------------------- |
| 平日 08:15–13:45      | 盤中與晨報，有人正在看                                                      |
| 每天 21:55–次日 00:20 | 22:00 籌碼到 23:25 大標是一條鏈，後一支讀前一支的結果；中途換版會新舊版混算 |
| 每天 01:55–02:05      | 02:00 健康檢查會連 API，重啟會讓它誤報                                      |
| 週一 02:25–02:35      | 週一深度檢查，同上                                                          |

16:10 到 21:35 那幾支排程不用避開：它們不經過 API，而且跑起來以後讀的是自己那一版的資料夾，換版不影響正在跑的那一次。

用 cd-puller 的 `evaluate_blackout` 逐分鐘算（含引擎內建的每天 22:20–00:20），可以開工的時段是：平日 00:20–01:34、02:05–07:54（週一從 02:35 起）、13:45–21:34；週末 00:20–01:34、02:05–21:34。

## 3. 資源用量（實測）

2026-12-09 在 mac-mini（10 核、16 GB）上，用 `cb2d3127` 的乾淨匯出原始碼（`git archive`，跟 cd-puller 一樣不含 `.git`）實跑，npm 快取已熱：

| 步驟                                                           | 實際耗時 | CPU 時間 | 記憶體高峰 |
| -------------------------------------------------------------- | -------- | -------- | ---------- |
| `npm ci --ignore-scripts`                                      | 10.8 秒  | 5.3 秒   | 約 0.85 GB |
| `build-pd-release.mjs`（含 vite build 與 `npm ci --omit=dev`） | 9.0 秒   | 10.5 秒  | 約 1.2 GB  |

- 磁碟：新 release 139 MB（長期保留，最多 10 個）；暫存的原始碼加 `node_modules` 實測 535 MB（打包時另有工作副本，峰值會再高一些），換版結束後清掉。cd-puller 在 SSD 可用空間低於 10 GiB 時拒跑。
- 網路：每輪先 `git ls-remote`；有新 commit 才抓 GitHub check-runs 與 git mirror。換版時兩次 `npm ci` 會連 npm registry（快取命中時大多不重新下載）。
- 沒有新 commit 的輪次只跑 `ls-remote`，數秒內結束。
- **沒量到的**：npm 快取全冷時的 `npm ci`。第一次換版建議先人工預熱快取（跑一次 `npm ci`，指定同一個快取目錄）。

## 4. 啟用前的前置條件（CD-5b）

> 程式與操作卡已合入本庫；正式機切換、安裝 plist 與開啟 registry 須待完成同機排練並由 HA 轉本人同意後，依 [MIGRATION.md](MIGRATION.md) 由 asst-pd 執行、t8 協助。

1. **（CD-5b 已完成）`SHA256SUMS` 涵蓋 `node_modules`（排除 symlink）**：`build-pd-release.mjs` 的 `SHA256SUMS` 已納入 `node_modules` 一般檔案（略過 symlink 如 `node_modules/.bin/*`），`--verify` 同步檢查，並經 `cd_puller.py` 的 `ensure_release_manifest_and_sums` 驗證通過。
2. **（CD-5b 已完成）`deploy/cd/pd-cd.mjs`**：已實作第 1 節的 `preflight`、`activate`（原子切換 `current`＋重啟兩服務）、`healthcheck`（rollback 呼叫 `activate` 指回前一版），附離線單元與真實程序還原演練測試，並由 `build-pd-release.mjs` 打包進 release。
3. **（CD-5b 程式已完成；正式機切換由 asst-pd 執行、t8 協助，須先有本人同意並依 [MIGRATION.md](MIGRATION.md) 辦理）兩支 plist 改指 `current`，且 API 已可從 symlink 啟動**：
   - `scripts/vercel-api-server-runtime.mjs` 的 `evaluateExpectedRepoDir` 與 `shouldLoadLocalDotEnv` 已改為先解析 `realpath` 再比對，並附從 symlink 啟動載入 `.env.local` 的測試。
   - 兩支 plist 改指 `current`、拿掉 `APP_BUILD_SHA`／`GIT_SHA`／`APP_OVERLAY_DIGEST` 與評估保留 `LOAD_LOCAL_DOTENV=1` 的實際切換步驟已寫入 [MIGRATION.md](MIGRATION.md)，由 asst-pd 執行、t8 協助，須先有本人同意，不在 PR 內動正式機。
4. **第一次換版的基準要用新公開庫的 SHA**：正式機目前跑 `releases/d704b021…`，那是舊私有庫的 SHA，不能當 cd-puller 的基準：
   - cd-puller 算變更檔時會跑 `git merge-base --is-ancestor <基準> <新 SHA>`；基準不在新公開庫歷史裡，git 回 128，cd-puller 直接丟 `GIT_DIFF_FAILED`，`approve-gate` 也繞不過。
   - `releases/d704b021…` 裡沒有 `deploy/cd/pd-cd.mjs`，契約的 rollback 從前一版 release 執行它，必定因缺檔失敗。
   - 做法：啟用 CD 前，由 asst-pd 執行、t8 協助（須先有本人同意）依 [MIGRATION.md](MIGRATION.md) 用一個已含 `pd-cd.mjs` 的新公開庫 commit 手動打包並切換一版（plist 已改指 `current`），確認健康後，把這個公開庫 SHA 寫進 cd-puller 的 `state.json` 當基準，兩處都要寫：`repos["qw2811569/portfolio-dashboard"].last_completed_sha`，以及 `components["pd-web"]`（含 `repo` 與 `current_sha`）。只寫前者的話，第一次自動換版的 `{prev_sha}`、`{prev_release_dir}` 會是空的，preflight 會失敗、也沒有前一版可退。之後 CD 的第一次換版才有可退回、而且帶 `pd-cd.mjs` 的前一版。
5. **私有覆蓋對照檔**：`~/.config/jcv/portfolio-dashboard/private-overlay.json`（`0600`）由 HA 放好。`prepare_release` 不帶 `--private-overlay`，所以用 `build-pd-release.mjs` 的預設路徑；檔案不在就 fail closed，不會產出未套覆蓋的 release。
6. 新公開庫 main CI 已綠（PD-3 已合，`cb2d3127` 的 `verify-local` 與 `backlog-tracker` 都是 success）。

## 5. 不在 PR 範圍（正式機執行項）

- 不安裝、不載入任何 plist；不改正式機；不開 registry。
- `build-pd-release.mjs`、`deploy/cd/pd-cd.mjs`、`deploy/cd/pd-migrate.py`、`vercel-api-server-runtime.mjs` 與遷移操作卡 [MIGRATION.md](MIGRATION.md) 已進版控；正式機切換與啟用由 asst-pd 執行、t8 協助，須先有本人同意並照 [MIGRATION.md](MIGRATION.md) 辦理。
