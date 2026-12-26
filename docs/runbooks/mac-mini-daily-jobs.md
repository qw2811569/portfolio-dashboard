# mac-mini 每日排程表

給 t8 建卡與驗收。PD-37 提供 21 項入口，不安裝排程。舊版 23 項另有 PD-35 的 `collect-chips` 及 Podcast 的 `podcast-snapshot`，不要重複派工。以下時間均為 Asia/Taipei。排程時刻、天別及上限以 [schedule.mjs](../../scripts/cron/schedule.mjs) 為準。

## 上線前

1. 工作目錄設為已通過 `--verify` 的 release 根目錄，使用該版 Node 與正式相依套件。所有列都用同一組 `PD_STORAGE_LOCAL_ONLY`（必須啟用）、`STORAGE_LOCAL_DATA_DIR`（絕對路徑，與 pd-api 相同）。若使用外置環境檔，沿用 `LOAD_LOCAL_DOTENV`、`DEPLOY_ENV_DIR`，後者須是絕對路徑。不要在 argv 或日誌放憑證。工作不經 HTTP 回呼 pd-api，不需 `CRON_SECRET`。上游資料服務、模型、通知仍需要各自的連線。
   預熱和 API 共用快取目錄解析。依 [PD-35 目錄遷移規則](chips-local-ssd.md)，`FINMIND_CACHE_DIR` 可不設，或指定 `STORAGE_LOCAL_DATA_DIR` 下 `finmind-cache/` 的相同絕對路徑。若衝突，先核對備份並遷移，勿透過改寫完成紀錄跳過。

2. 先核對 SSD 的有效帳戶、`holdings.json`、`tracked-stocks__*__latest.json`。追蹤清單由使用者儲存時同步，沒有舊 timer。若仍是六月舊檔，先從已核准來源恢復或重新同步，再驗名單與更新時間。不要以範例名單、舊瀏覽器匯出或檔案 mtime 充當現況。快照另需 `research-index.json`、`strategy-brain.json`、`analysis-history-index.json`。
3. 表中「F」為 `FINMIND_TOKEN`。「AI」沿用 `AI_PROVIDER`、`AI_API_KEY` 或 `ANTHROPIC_API_KEY`，依既有供應商設定使用 `AI_API_ENDPOINT`、`AI_MODE`、`GEMINI_API_KEY`、`GEMINI_MODEL`。告警管道依原設定使用 `GITHUB_REPOSITORY`、`GITHUB_TOKEN` 或 `TELEGRAM_BOT_TOKEN`、`TELEGRAM_CHAT_ID`。不要為本票變更模型、提示詞或告警接收者。
4. 首次切換若沒有可用近端收盤價，估值先暫停。首個交易日完成收盤採集，再補跑當日估值。不要用今天的持倉回填過去的持倉證據。

## t8 逐項排程

每列完整 argv 是 `node scripts/cron/run-cron.mjs` 後接「job」欄的一個參數。檔案相對於 `STORAGE_LOCAL_DATA_DIR`，D 是工作日鍵 `YYYY-MM-DD`，星號代表分帳戶、標的或資料集。每列「估／限」都是分鐘，為規劃值，尚未在正式環境計時。請由 t8 對整個程序群組設定硬逾時，包含 Python 和 HPI 子程序。逾時不等於成功。

- **交易** 在非交易日跳過，exit 0，不取資料、不寫檔。使用 repository 的 `isTradingDay` 行事曆。**每天** 在週末與休市日仍工作。**週一** 在休市週一仍工作，其他日跳過且不寫檔。
- **每列同日重跑** 都先檢查同一 job、D 的完成紀錄。已成功就 exit 0，不重寫產物、不再叫模型。失敗或中斷的重試行為見末欄。共用結束碼見下節。
- FinMind 每週日 00:00–07:00 維護，資料工作避開這段，補歷史也適用。法人資料 18:00 之後才完整。FinMind 的股價 17:30 更新，外資持股、融資 21:00 之後才更新，太早跑只會拿到前一個交易日。程式在登記的公布時間加 60 分鐘之前不寫當天資料，所以融資要排在 22:00 之後。改這張表不會改到正式機：launchd 的 plist 各自寫死時間，換版時要一起改。相依工作等前項成功並確認產物日期才執行，勿只看時間。

| 台北  | job                                         | 頻率 | 額外 env                                                            | 估／限   | 主要產物                                                                                                                                                            | 歷史與失敗重試                                                                                             |
| ----- | ------------------------------------------- | ---- | ------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 02:00 | `server-health`                             | 每天 | 無                                                                  | 1／5     | `server-health/{D.json,latest.md}`                                                                                                                                  | 只查當下可讀的前日資料，修復後重查                                                                         |
| 02:30 | `deep-scan`                                 | 週一 | 無                                                                  | 1／5     | `deep-scan/{latest,D}.{json,md}`                                                                                                                                    | 只做本週本機檢查，失敗重查                                                                                 |
| 07:05 | `finmind-health`                            | 每天 | F                                                                   | 1／5     | `finmind-health/finmind-tier-health.json`                                                                                                                           | 只查當下等級與額度，更新警示                                                                               |
| 07:15 | `compute-valuations`                        | 每天 | F                                                                   | 5–20／45 | `valuation/*.json`                                                                                                                                                  | 只重算目前估值，依最近可用收盤價                                                                           |
| 07:30 | `collect-corporate-action-preannouncements` | 交易 | 無                                                                  | 1–3／10  | `corporate-actions/**` 原始檔及 index                                                                                                                               | 只存捕獲時四張表，同小時相同內容重用，跨小時另留紀錄                                                       |
| 08:30 | `morning-note`                              | 交易 | AI、F                                                               | 2–8／20  | `snapshot/morning-note/D.json`                                                                                                                                      | 只產當日晨報，失敗重試可能再叫模型                                                                         |
| 16:10 | `collect-daily-events`                      | 交易 | F，選用 `EVENT_COLLECTION_CODES`                                    | 1–5／15  | `daily-events/latest.json`                                                                                                                                          | 只重建目前行事曆，標的取自追蹤清單。0 檔算失敗，保留上次資料                                               |
| 17:30 | `collect-target-prices`                     | 交易 | AI，選用 `USE_CMONEY_NOTES`、`USE_GEMINI_GROUNDING`                 | 2–5／10  | `analyst-reports/*.json`、`target-prices/*.json`                                                                                                                    | 只抓現況，重試會重抓報告，從已接受版本產生目標價                                                           |
| 17:45 | `warm-finmind-dataset@price`                | 交易 | F                                                                   | 5–20／35 | `finmind-cache/day/price/*/D.json`                                                                                                                                  | 可補區間，重查日快取                                                                                       |
| 18:00 | `collect-news`                              | 交易 | 無                                                                  | 2–10／20 | `news-feed/latest.json`、`news-feed/coverage/latest.json`                                                                                                           | 只抓最新，全數失敗保留上次資料                                                                             |
| 18:10 | `warm-finmind-dataset@institutional`        | 交易 | F                                                                   | 5–20／35 | `finmind-cache/day/institutional/*/D.json`                                                                                                                          | 可補區間，重查日快取                                                                                       |
| 19:30 | `warm-finmind-dataset@valuation`            | 交易 | F                                                                   | 5–20／35 | `finmind-cache/day/valuation/*/D.json`                                                                                                                              | 可補區間，重查日快取                                                                                       |
| 21:35 | `warm-finmind-dataset@shareholding`         | 交易 | F                                                                   | 5–20／35 | `finmind-cache/day/shareholding/*/D.json`                                                                                                                           | 可補區間，重查日快取                                                                                       |
| 22:01 | `collect-close`                             | 交易 | `SHIOAJI_COLLECTOR_PYTHON`、`SHIOAJI_API_KEY`、`SHIOAJI_SECRET_KEY` | 1–6／10  | `close-price/D.json`、`holdings-evidence/portfolios/*/D.json`                                                                                                       | 僅當日，唯讀採集。已封存有異動就報衝突，不覆蓋                                                             |
| 22:05 | `warm-finmind-dataset@margin`               | 交易 | F                                                                   | 5–20／35 | `finmind-cache/day/margin/*/D.json`                                                                                                                                 | 可補區間，重查日快取                                                                                       |
| 22:10 | `daily-snapshot`                            | 每天 | F                                                                   | 1–5／10  | `portfolio-snapshots/portfolios__*__snapshots__D.json`、`snapshot/{research,brain,portfolio-state,localStorage-checkpoint,daily-manifest}/`、`benchmark-snapshots/` | 只存當日狀態，重試會重建，另執行原保留期清理                                                               |
| 22:30 | `chips-correctness-gate`                    | 交易 | F、告警                                                             | 1–5／15  | `chips-correctness/{latest.json,latest.md,D.json}`                                                                                                                  | 只驗當日籌碼，過期需先修上游，保留原比對及變異偵測設定                                                     |
| 22:35 | `generate-daily-analysis`                   | 交易 | AI、F、`PORTFOLIO_AUTH_SECRET`                                      | 2–12／20 | `analysis-history-index.json`、分帳戶分析紀錄                                                                                                                       | 只讀當日快照，已有可用分析跳過，失敗可能再叫模型                                                           |
| 22:55 | `confirm-daily-report`                      | 交易 | F                                                                   | 1–5／10  | 同上，更新報告階段與確認證據                                                                                                                                        | 僅當日，已定稿跳過，資料未齊稍後再試                                                                       |
| 23:05 | `benchmark-lane-verify`                     | 每天 | 告警                                                                | 1–5／15  | `benchmark-verify/` 的判定、state、receipt                                                                                                                          | 自動回看 60 天，重查現有快照，不生成遺失的觀測                                                             |
| 23:25 | `holdings-price-index`                      | 每天 | F、告警                                                             | 1–8／25  | `holdings-price-index/portfolios/*/`、`hpi-receipts/D.json`                                                                                                         | 每日自動算到前一個交易日並寫入正式區（`--mode promote`），須有該目標交易日的收盤與封存持倉才能執行或補區間 |

交易日主線為收盤價 → 當日快照 → 收盤分析 → 定稿 → 大盤驗證 → HPI。收盤價在 22:00 前拒絕封存，定稿至少要過 21:30。HPI 每日 23:25 以 `--mode promote` 計算前一個交易日並寫入正式區，對齊同晚大盤快照的資料日；歷史缺口須獨立記錄，不能以過期快照取代主線輸入。休市日快照與 HPI 照跑，用原有最近交易日回查邏輯。籌碼檢查須等 PD-35 的 `collect-chips` 當日產物。週日估值及額度檢查延後到維護結束，t8 的過期告警門檻也要按新時間調整。

換版日 23:08 前預留停止啟動工作的時間。若某列可能跨版，先等新版本就緒，再從新版本執行該列，避免兩版並跑。跨午夜後不要將新觀測改填前一天。

## 結束碼與驗收

| exit | t8 處理                                                                                                         |
| ---- | --------------------------------------------------------------------------------------------------------------- |
| 0    | stdout 的 `completed`、`already done`、`skipped` 分別為本次完成、先前完成、休市或非排程日。跳過不代表有新產物。 |
| 2    | job、日期、參數或 SSD 設定不合法。修正後重試。                                                                  |
| 3    | 尚未到封存時間、維護、輸入不完整、工作未產出或檢查未過。先查相依產物及檢查報告。                                |
| 4    | worker 例外、儲存失敗、完成紀錄損壞。先查 stderr 的工作名、工作日、name、code、message，再檢查資料完整性。      |
| 5    | 另一程序持鎖，等它結束後查完成紀錄。                                                                            |

22:35 那支回 3：先看當天收盤檔在不在，在就再跑一次；還是 3 就再一次（被中斷後 10 分鐘內重跑，第一次一定失敗）。

### 失敗診斷與遮罩

每日入口在 stderr 記錄拋出的例外。只保留格式合格的例外名稱、符號錯誤碼和預先定義的原因。其餘訊息顯示 `[redacted]`，不記錄原文、堆疊或 payload。若工作和失敗標記都寫不成，另記一行 `marker`，主錯誤仍是原工作例外。已完成的補跑在 FinMind 維護中仍回 0。

- 收盤、追蹤清單、日快取、目標價、估值、快照、分析、定稿、晨報和籌碼檢查會把帳戶、逐檔資料或結果物件放進 logger。入口對這些 logger 省略逐筆 info，保留遮罩後的 warn 和 error。HPI 子程序的原始輸出含帳戶資料，沿用私有 receipt。
- 程序內 API（例如事件、公告、FinMind、收盤價）會直接把代號、請求或上游錯誤交給 `console.warn`、`console.error`。CLI 只在執行 worker 期間遮罩這兩個方法，結束即還原。保留一般 log、info、debug，也不更改 pd-api 的 logger。

完成後才原子寫入 `cron-runs/<job>/D.json`。共用 `cron-locks/` 跨程序鎖；部分工作另寫 `last-success/`、工作日誌和 `alerts.jsonl`。pd-api 和每日入口的 stderr 逐行加台北 ISO 時間。成功後產物若被移走，重跑仍會讀完成紀錄，先查原始資料與備份。多檔寫入、模型請求、外部告警與完成紀錄沒有共同交易，斷電或逾時後可能留部分檔案或重發請求。勿直接刪鎖、覆寫封存或把成功紀錄當成內容查核。

夜間健康檢查讀昨天的快照、FinMind，以及截至昨天最近交易日的收盤、分析、晨報、新聞、事件與籌碼檢查。週一深掃彙整本機結果。這兩項不測 HTTP、舊 VM 服務或排程是否真的觸發。t8 另核對每列啟動時間、結束碼、資料日期與帳戶覆蓋。晨報可能使用既有降級內容，分析可能為 partial，快取有可靠空資料證據時可無列。驗收須看狀態與缺項。

## 第一次啟用（HPI 正式區）

自動排程 `runHpi` 會先檢查所有適用組合的正式區 head。**若全部組合都還沒有正式區**，排程不啟動子程序、exit 3、不寫完成紀錄，並在 stderr 記「`holdings-price-index 正式區還沒啟用，要先手動跑一次`」；讀正式區 head 失敗時同樣直接 exit 3。12/31 換版當晚舊版 22:20 已留下 `cron-runs/holdings-price-index/2026-12-31.json`，23:25 排程會印 `already done`、不會自己跑，實際啟用由安裝包腳本逐步驗收，本節只留規則。

- `exit 0` 和 `written` 也可能是退件（`rejected`），每一步都必須確認紀錄種類是 `candidate`。
- `shadow` 和 `promote` 不是同一份租約，第 1 步過關後可以直接做第 2 步。

**任何一步沒過就停，不可以跳到下一步。起點設錯不能倒退。** 第 2 步沒過，不可以改跑第 4 步。

| 指令                                                                                       | 過關條件                                                                                                                                                     | 沒過怎麼辦                                                                                      |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| 1. `node scripts/compute-holdings-price-index.mjs --mode shadow --target-date 2026-12-31`  | exit `0`；每組 `headReadback` 是 `verified`、head 到 `2026-12-31`；且該 head 目前 `planHash` 底下，`2026-12-18` 起每個交易日都是 `candidate`（9 個交易日）。 | 停止並查收據與試算觀測檔；不得進第 2 步。                                                       |
| 2. `node scripts/compute-holdings-price-index.mjs --mode promote --target-date 2026-12-18` | exit `0`；每組正式 head 是 `2026-12-18`、`latestRecordKind` 是 `candidate`。                                                                                 | 停止並查收據；**不可以改跑第 4 步**。                                                           |
| 3. `sleep 300`（從第 2 步結束起算）                                                        | 第 2 步已過關，且自程序結束起滿 300 秒（正式區租約 240 秒＋接管餘裕 30 秒＝270 秒）。                                                                        | 補足剩餘秒數再做第 4 步。                                                                       |
| 4. `node scripts/compute-holdings-price-index.mjs --mode promote --target-date 2026-12-30` | exit `0`；每組正式 head 是 `2026-12-30`、`latestRecordKind` 是 `candidate`。                                                                                 | 若為 `plan_busy`（exit `2`），等 5 分鐘用同一條指令重跑（不刪鎖、不改檔）；其餘失敗停止查收據。 |
| 5. `GET /api/holdings-price-index?portfolioId=<組合>`（每個適用組合各查一次）              | HTTP `200`、`status` 是 `ready`、`index.observationDate` 是 `2026-12-30`、`index.alignedDayCount` 是 `6`。                                                   | 停止並查正式 head、大盤驗證與 API 紀錄；不視為啟用完成。                                        |

## 自 2026-11-28(Sat) 補資料

截至盤點的最新完整交易日是 2026-12-11(Fri)。依專案行事曆，區間有 2026-11-30(Mon) 至 2026-12-04(Fri)、2026-12-07(Mon) 至 2026-12-11(Fri) 共十個交易日。實際補跑時，把下列終日延至上游已完整的最新交易日，包含首尾。2026-12-14(Mon) 收盤及各來源就緒後才納入。

1. 先核對真實持倉、追蹤清單和既有備份。籌碼歷史按 PD-35 補。五項預熱依上表逐項跑，避免同時耗用額度。每個日期沿用原查詢視窗，依當前名單填日快取，歷史補跑不推進今日成功標記。長區間依額度拆日。
2. HPI 的 `--date`／`--from`／`--to` 代表**執行日（哪一晚跑）**，每次實際計算的是**該執行日之前最近的交易日**（不是執行日當天）。執行前先核對各目標交易日收盤、各帳戶的原始持倉證據、公司行動紀錄與既有正式區 head。沒有原始證據的日子保留缺口。區間在第一個失敗日停止，修復後用相同參數重跑已成功日會跳過。不要倒退 head。**這批不補 2026-11-28 至 2026-12-11 的 HPI 歷史資料**，下方只保留預熱範例。
3. 表內其餘項目不接受歷史日期。大盤驗證重看現有視窗，其餘依列出的時段跑一次更新當下資料。新聞、報告、目標價、估值、事件、晨報、收盤分析及快照的新產物都不能證明過去十天已補齊。健康報告無法還原停機時的狀態。

```sh
for dataset in price institutional shareholding valuation margin
do
  node scripts/cron/run-cron.mjs "warm-finmind-dataset@$dataset" --from 2026-11-28 --to 2026-12-11 || exit $?
done
```

單日可將區間參數換成 `--date 2026-12-11`（對 HPI 而言，`--date D` 指執行日 `D`，實際算的是 `D` 前一個交易日；若要指定目標交易日，請改用 `scripts/compute-holdings-price-index.mjs --mode promote --target-date <目標交易日>`）。不接受未來日、反向區間或無效日期。

## L3 semantic-class

- **INVARIANT**　頁面資料空白或過期。休市跳過、舊快照、上游失敗都不能冒充新產物。
- **DISCOVERY**　`rg --files deploy/systemd -g '*.timer'` 列出 23 項，對照 `api/cron/`、`agent-bridge-standalone/workers/`、`scripts/build-pd-release.mjs` 及 `scripts/vercel-api-server.mjs`。
- **SURFACES**　扣除 PD-35 採集與 Podcast，逐項驗 21 個入口、SSD 產物、worker 打包、API 及入口的 stderr。
- **BOUNDARY_MATRIX**　交易日、週末、平日休市、維護、重跑、鎖衝突、封存前、缺資料、失敗續跑、非法日期、缺少 worker。
- **MUTATION_EVIDENCE**　舊版缺入口及打包檔時新測試失敗。`npm run check:daily-jobs` 在 static 階段逐檔移除驗證，缺檔時要求驗證失敗。入口及產物測試由 `verify:local:tests` 收錄，避免在 static 重複啟動子程序。單獨驗全部日程工作可執行 `npm run test:daily-jobs`。上游使用替身，正式排程、模型品質、真實資料和獨立審查另驗。
