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
- `manual_gate_paths`：`deploy/cd.json`、`deploy/cd/pd-cd.mjs`、`config/launchd/**`、`scripts/build-pd-release.mjs`、`scripts/release/**`（私有覆蓋層）。這些有改動時 CD 不自動換版，要人工 `approve-gate`。cd-puller 先判人工閘門、再判 `path_filters`，所以閘門只列會影響換版行為的檔，不放整個 `deploy/cd/`（不然改這份 README 也會卡住換版）。
- `required_checks`：`verify-local`（CI）與 `backlog-tracker`（main push）。這兩個是 main 合併 commit 上實際出現的 check 名稱（以 `cb2d3127` 核對）。
- `keep_releases: 3`：一個 release 約 139 MB（見第 3 節），保留 3 個約 0.42 GB。

## 2. 新排程：獨立 LaunchAgent `local.jcv.cd-puller`（需本人核准）

PD 的換版要在 prepare 階段打包前端，不適合繼續掛在 `com.jiucai.mac-disk-watch` 的試點 wrapper 上：試點每輪只給 240 秒，而且會拉長 `prod_watch` 的巡檢間隔。所以改用 jcv-ops `DEPLOY.md` 第六節的方案 B，獨立一支 LaunchAgent。

| 項目           | 方案                                                                                                                                                                                                                                               |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 新增 plist     | `~/Library/LaunchAgents/local.jcv.cd-puller.plist`（以 jcv-ops `macmini/cd-puller/local.jcv.cd-puller.plist.draft` 為底），全機共用一支，五個 repo 都由它換版                                                                                      |
| 多久跑一次     | `StartInterval` 900 秒（每 15 分鐘），`RunAtLoad` false                                                                                                                                                                                            |
| 每輪時間上限   | `--budget-sec 480`（草稿原為 240，PD 需要打包所以拉高；PD 元件 `budget_sec` 也是 480）                                                                                                                                                             |
| 優先權         | `Nice` 5、`LowPriorityIO` true                                                                                                                                                                                                                     |
| 相對草稿的增補 | `EnvironmentVariables` 加 `npm_config_cache=/Volumes/JCV-Projects/runtime/_cd/npm-cache`（npm 快取放 SSD，不放內碟 `~/.npm`）；`PATH` 前面加 `/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin`（`npm` 的 shebang 要找得到固定版 node） |
| 退場           | `com.jiucai.mac-disk-watch` 退回只跑 `prod_watch.py`（jcv-ops `DEPLOY.md` 第七節的回退步驟），試點 wrapper 停用；並把 `local.jcv.cd-puller` 加進 `prod-watch` 的監看清單                                                                           |
| 切換時機       | 現行試點 `--dry-run` 觀察窗（至 12/11 09:10）結束、通過 48 小時標準之後                                                                                                                                                                            |

### 為什麼是 480 秒

cd-puller 除了契約裡的禁止窗，還內建全域禁止窗：平日 15:00–23:00、週三與週五 13:00–22:00（Podcast 放料）、每天 00:00–00:15、每小時 :02–:08 與 :32–:38。它只在「離下一個禁止窗還有超過 budget 秒」時才開始換版。每小時兩個窗之間只有 24 分鐘空檔：

- budget 480 秒時，一輪可以開工的時段是每小時 :08–:24 與 :38–:54（各 16 分鐘）。這比 15 分鐘的排程間隔長，所以不管 launchd 的起算點落在哪，每半小時至少有一輪能開工。
- budget 若設 600 秒，可開工時段縮成 14 分鐘，短於 15 分鐘間隔；起算點剛好落在邊界時，可能每一輪都落在不能開工的時段，永遠換不了版。

### PD 可換版的時段

全域窗加上 PD 自己的盤中窗（平日 08:15–13:45，看盤時不重啟服務），PD 實際可開工換版的時段是：週一、二、四 00:15–08:15、13:45–15:00、23:00–24:00；週三、五 00:15–08:15、23:00–24:00（13:45–15:00 被 Podcast 放料窗蓋掉）；週末全天。以上都再扣掉每小時的禁止窗，並且離下一個禁止窗要超過 480 秒。用 cd-puller 的 `evaluate_blackout` 逐分鐘算：週一、四（2026-12-14、12-10）早上到 07:54 為止每小時 :08–:24、:38–:54 可開工，下午 13:45–13:54、14:08–14:24、14:38–14:52，晚上 23:08–23:24、23:38–23:52；週三、五（12-09、12-11）下午沒有可開工時段，早上與晚上同上。週六把 launchd 起算點從 0 到 900 秒每 10 秒試一次，兩次能開工的排程之間最長隔 30 分鐘。

## 3. 資源用量（實測）

2026-12-09 在 mac-mini（10 核、16 GB）上，用 `cb2d3127` 的乾淨匯出原始碼（`git archive`，跟 cd-puller 一樣不含 `.git`）實跑，npm 快取已熱：

| 步驟                                                           | 實際耗時 | CPU 時間 | 記憶體高峰 |
| -------------------------------------------------------------- | -------- | -------- | ---------- |
| `npm ci --ignore-scripts`                                      | 10.8 秒  | 5.3 秒   | 約 0.85 GB |
| `build-pd-release.mjs`（含 vite build 與 `npm ci --omit=dev`） | 9.0 秒   | 10.5 秒  | 約 1.2 GB  |

- 磁碟：新 release 139 MB（長期保留，最多 3 個）；暫存的原始碼加 `node_modules` 實測 535 MB（打包時另有工作副本，峰值會再高一些），換版結束後清掉。cd-puller 在 SSD 可用空間低於 10 GiB 時拒跑。
- 網路：每輪先 `git ls-remote`；有新 commit 才抓 GitHub check-runs 與 git mirror。換版時兩次 `npm ci` 會連 npm registry（快取命中時大多不重新下載）。
- 沒有新 commit 的輪次只跑 `ls-remote`，數秒內結束。
- **沒量到的**：npm 快取全冷時的 `npm ci`。480 秒約是熱快取總耗時（約 25 秒）的二十倍，但第一次換版建議先人工預熱快取（跑一次 `npm ci`，指定同一個快取目錄）。

## 4. 啟用前的前置條件（CD-5b，另開票）

1. **`SHA256SUMS` 要涵蓋 `node_modules`**：`build-pd-release.mjs` 產生的 `SHA256SUMS` 刻意不列 `node_modules`，可是 cd-puller 在 activate 前會要求 release 內每個檔都列在 `SHA256SUMS`，不然判 `VERIFY_FAILED`。實測（用 cd-puller 的 `ensure_release_manifest_and_sums` 跑 `cb2d3127` 的 release）回 `unexpected release file(s): node_modules/.package-lock.json, …`。要改 `build-pd-release.mjs`，讓 `SHA256SUMS` 也涵蓋 `node_modules`，`--verify` 同步。
2. **`deploy/cd/pd-cd.mjs`**：實作第 1 節的 preflight、activate、healthcheck（rollback 用 activate 指回前一版），附離線測試；並讓 `build-pd-release.mjs` 把 `deploy/cd/pd-cd.mjs` 打包進 release（activate、rollback 從 release 目錄內執行它）。
3. **兩支 plist 改指 `current`，而且 API 要先能從 symlink 啟動**：現在 `com.portfolio.local-server` 與 `local.jcv.pd-api` 直接指 `releases/<sha>`。要改成 `current/...`，換版才只需切 symlink 加重啟。但照現在的程式，光改 plist 會讓 API 起不來：
   - `scripts/vercel-api-server-runtime.mjs` 的 `evaluateExpectedRepoDir` 用 `path.resolve` 比對 `process.cwd()` 與 `EXPECTED_REPO_DIR`。`WorkingDirectory` 是 symlink 時，macOS 的 `process.cwd()` 回的是解析後的 `releases/<sha>`，跟 `EXPECTED_REPO_DIR=…/current` 不相等，服務會以 exit 78 拒絕啟動。CD-5b 要改成兩邊都先 `realpath` 再比。
   - `config/launchd/local.jcv.pd-api.plist.template` 把 `APP_BUILD_SHA` 寫死在 plist 裡；換版後 `resolveRuntimeReleaseIdentity` 會發現它跟新 release 的 `.jcv-release-manifest.json` 不符而拋錯。改指 `current` 的 plist 要拿掉 `APP_BUILD_SHA`（版本改由 release 內的 manifest 決定），遷移操作卡要明寫這一步。
   - 同一支檔的 `shouldLoadLocalDotEnv` 也要改：plist 沒設 `LOAD_LOCAL_DOTENV=1`，它就靠「`import.meta.url` 等於 `pathToFileURL(path.resolve(process.argv[1]))`」判斷自己是不是主程式。從 `current/...` 啟動時，Node 會把主程式的 `import.meta.url` 解析成 `releases/<sha>/...`，`process.argv[1]` 卻還是 `current/...`（本機實測確認），兩邊不相等，`.env.local` 會被靜默略過，而 `/healthz` 照樣回 `ok:true`。CD-5b 要改成比對 realpath（或重用 `scripts/lib/is-main-module.mjs`），加一個從 symlink 啟動時 `.env.local` 確實載入的測試；遷移操作卡另外評估是否在 plist 明設 `LOAD_LOCAL_DOTENV=1`。
   - plist 變更由 HA 照遷移操作卡做，不在 PR 內執行。
4. **第一次換版的基準要用新公開庫的 SHA**：正式機目前跑 `releases/d704b021…`，那是舊私有庫的 SHA，不能當 cd-puller 的基準：
   - cd-puller 算變更檔時會跑 `git merge-base --is-ancestor <基準> <新 SHA>`；基準不在新公開庫歷史裡，git 回 128，cd-puller 直接丟 `GIT_DIFF_FAILED`，`approve-gate` 也繞不過。
   - `releases/d704b021…` 裡沒有 `deploy/cd/pd-cd.mjs`，契約的 rollback 從前一版 release 執行它，必定因缺檔失敗。
   - 做法：啟用 CD 前，由 HA 照 `DEPLOY.md` 用一個已含 `pd-cd.mjs` 的新公開庫 commit 手動打包並切換一版（plist 已改指 `current`），確認健康後，把這個公開庫 SHA 寫進 cd-puller 的 `state.json` 當基準，兩處都要寫：`repos["qw2811569/portfolio-dashboard"].last_completed_sha`，以及 `components["pd-web"]`（含 `repo` 與 `current_sha`）。只寫前者的話，第一次自動換版的 `{prev_sha}`、`{prev_release_dir}` 會是空的，preflight 會失敗、也沒有前一版可退。之後 CD 的第一次換版才有可退回、而且帶 `pd-cd.mjs` 的前一版。
5. **私有覆蓋對照檔**：`~/.config/jcv/portfolio-dashboard/private-overlay.json`（`0600`）由 HA 放好。`prepare_release` 不帶 `--private-overlay`，所以用 `build-pd-release.mjs` 的預設路徑；檔案不在就 fail closed，不會產出未套覆蓋的 release。
6. 新公開庫 main CI 已綠（PD-3 已合，`cb2d3127` 的 `verify-local` 與 `backlog-tracker` 都是 success）。

## 5. 不在本 PR 範圍

- 不安裝、不載入任何 plist；不改正式機；不開 registry。
- 不改 `build-pd-release.mjs`、不新增 `pd-cd.mjs`（第 4 節第 1、2 項）。
