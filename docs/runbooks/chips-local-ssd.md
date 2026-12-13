# 本機 SSD 儲存與每日籌碼

## 切換與回復

1. 安裝前暫停寫入，備份原設定與資料根目錄。核對每個業務所需檔案、日期、權限與備份，特別是持倉、事件、追蹤清單。下表「待核」無法證明有檔。未確認必要資料已遷入，先停止切換，避免把缺檔當新帳戶。
2. API 和排程使用同一份部署設定。設定 `PD_STORAGE_LOCAL_ONLY=1`、`STORAGE_LOCAL_DATA_DIR` 為同一個絕對路徑。把下表每個完整 env 名稱都設為 `local`，包括原本未設的六項。移除舊 `STORAGE_PRIMARY_OPS_LAST_SUCCESS`。將現有 `STORAGE_SHADOW_READ_*`、`STORAGE_SHADOW_WRITE_*` 全設為 `false`，含共用的 `OPS_LAST_SUCCESS`。不要另設資料目錄或分開的 `CRON_LOCK_DIR`。
3. SSD 模式優先於各 store 的雲端預設與覆寫，停用 shadow。檔案版本使用內容雜湊，條件寫入由同機、同鎖目錄的程序互斥，先比對再原子換檔。只適用單機。未開 SSD 模式仍沿用舊契約，單改 primary 不足以切換日誌與有條件寫入的 store。
4. 在原始碼目錄執行 `node scripts/check-storage-env-names.mjs --env-dir "$DEPLOY_ENV_DIR"`。這項只檢查名稱。重啟後核對有效設定、API 回傳和檔案。若需回復，先停排程與寫入，保留切換後新檔，核對差異後成套回復版本、設定和資料。不可直接切回失聯遠端。

## 每日與補檔

排程由安裝方另行啟用。建議週一至五台北 22:00，法人資料 18:00 後才完整，避開週日 00:00–07:00 維護。WorkingDirectory 設為當前 release，使用 Node 絕對路徑。設 `TZ=Asia/Taipei`、`DEPLOY_ENV_DIR`（絕對路徑）、`LOAD_LOCAL_DOTENV=1`、`STORAGE_LOCAL_DATA_DIR` 和上述 SSD 設定。沿用 API 的 `.env.local` loader，`FINMIND_TOKEN` 只由該檔載入。不可把秘密放入 argv。無需 HTTP 或 `CRON_SECRET`。

```sh
node scripts/cron/run-collect-chips.mjs
node scripts/cron/run-collect-chips.mjs --date 2026-12-14
node scripts/cron/run-collect-chips.mjs --from 2026-11-28 --to 2026-12-14
```

補檔含首尾，按日期順序跑。範例迄日須在當日盤後資料齊備才使用。預估每個交易日約 1–6 分鐘，依核心 240 秒、焦點 45 秒、產業 60 秒預算估算，未量正式耗時。建議外層每個交易日上限 600 秒，區間依交易日數累加。第一個失敗日停止，可從該日續跑。補檔使用執行當下有效的本機追蹤清單，無法還原當時持倉。先確認 `portfolios/active.json`、對應的追蹤資料或投資組合快照可讀。

成功以日期為鍵寫 `chips-snapshot/YYYY-MM-DD.json`，含核心、焦點和產業結果。沿用上游快取，執行中有暫時的 `cron-locks/` 鎖。逐日輸出相對檔名、狀態、完整筆數與毫秒。CLI 不清舊檔、不寫 HTTP cron 心跳，依結束碼和每日檔監測。採現行 cron 失敗門檻，另要求至少八成符合 overview 當日完整性。少數缺漏或附加區段失敗時可為 `degraded`，不代表所有欄位已齊。已發布且仍達門檻的日期重跑直接略過，包含 degraded。

| 結束碼 | 處理 |
| --- | --- |
| 0 | 已寫入、已完成或休市略過 |
| 2 | 參數或 SSD 設定錯誤 |
| 3 | 未到盤後、追蹤資料不足、上游失敗或當日完整度不足 |
| 4 | 快照讀寫或鎖失敗 |
| 5 | 另一個收集程序持鎖 |

## 驗收

- 離線執行 `npm run check:chips-local` 和 `node scripts/check-local-chips.mjs <快照目錄>`。後者只列同日法人、融資皆有數值的筆數和總筆數，不列代號。
- 從 3002 以授權帳戶進籌碼頁。檢查 `POST /api/chips-overview`，使用頁面本身送出的帳戶和代碼，不指定日期。確認 HTTP 200、`meta.storage.source=local`、`meta.snapshotDate`、`provenance.resolvedTradingDay`、各列 `asOf.inst` / `asOf.margin` 和「截至」符合最新完整交易日。頂層 `date` 只是請求上界。另查焦點和產業區段各自日期。
- R1–R6 沿用交易日曆與完整日回查。缺當日先找上一完整交易日，清單確認無歷史才回 `zero-history` 和「尚無歷史資料」。讀取失敗或未齊時保留「資料未齊」，避免把故障說成零歷史或補零。

## Keyspace 與安裝設定

舊預設取自 `api/_lib/storage-keyspace-registry.js`。remote 為 hybrid 的 authority，primary 表示直接走選定後端。vercel 是舊預設，部分正式路徑未設定會拒絕執行。下列故障行為指舊 GCS 主存讀取發生例外時的 store 邊界。M 為 meta 讀取會退本機快取，沒有可用檔時回 degraded null。E 為一般讀取、版本或清單會丟錯，個別上層另有處理。正式檔案狀態只採施工單，未查正式機。

| Keyspace | 舊預設 | Env | 遠端失敗 | 本機檔 | 新值 |
| --- | --- | --- | --- | --- | --- |
| analysis_history | remote / gcs | STORAGE_PRIMARY_ANALYSIS_HISTORY | M / E | 待核 | local |
| snapshot.benchmark | remote / gcs | STORAGE_PRIMARY_BENCHMARK_SNAPSHOTS | E | 待核 | local |
| snapshot.benchmark-verify | remote / gcs | STORAGE_PRIMARY_BENCHMARK_VERIFY | E | 待核 | local |
| brain | remote / gcs | STORAGE_PRIMARY_BRAIN | M / E | 待核 | local |
| chips.daily_snapshot | remote / gcs | STORAGE_PRIMARY_CHIPS_SNAPSHOT | M / E，可能空白 | 有，至 2026-11-27 | local |
| close_price.daily | remote / gcs | STORAGE_PRIMARY_CLOSE_PRICE | M / E | 待核 | local |
| corporate_action_manifests | remote / gcs | STORAGE_PRIMARY_CORPORATE_ACTION_MANIFESTS | E | 待核 | local |
| corporate_action_preannouncements | remote / gcs | STORAGE_PRIMARY_CORPORATE_ACTION_PREANNOUNCEMENTS | E | 待核 | local |
| finmind.health | remote / vercel | STORAGE_PRIMARY_FINMIND_HEALTH | E | 待核 | local |
| holdings_evidence | remote / gcs | STORAGE_PRIMARY_HOLDINGS_EVIDENCE | E | 待核 | local |
| holdings_price_index | remote / gcs | STORAGE_PRIMARY_HOLDINGS_PRICE_INDEX | E | 待核 | local |
| holdings_price_index_shadow | remote / gcs | STORAGE_PRIMARY_HOLDINGS_PRICE_INDEX_SHADOW | E | 待核 | local |
| portfolio_events | remote / gcs | STORAGE_PRIMARY_PORTFOLIO_EVENTS | M / E | 待核 | local |
| portfolio_holdings | remote / gcs | STORAGE_PRIMARY_PORTFOLIO_HOLDINGS | M / E | 待核 | local |
| portfolio.snapshots | remote / gcs | STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS | M，清單可退本機 | 待核 | local |
| research | remote / vercel | STORAGE_PRIMARY_RESEARCH | M / E | 待核 | local |
| silent_drop_log | remote / vercel | STORAGE_PRIMARY_SILENT_DROP_LOG | E | 待核 | local |
| silent_drop_mute | remote / vercel | STORAGE_PRIMARY_SILENT_DROP_MUTE | 版本失敗後 M | 待核 | local |
| tdcc.large_holder_cache | remote / vercel | STORAGE_PRIMARY_TDCC_CACHE | M / E | 待核 | local |
| telemetry | remote / vercel | STORAGE_PRIMARY_TELEMETRY | M / E | 待核 | local |
| report.analyst_reports | primary / vercel | STORAGE_PRIMARY_ANALYST_REPORTS | E | 待核 | local |
| event.daily_events | primary / vercel | STORAGE_PRIMARY_DAILY_EVENTS | E | 待核 | local |
| snapshot.morning_note | primary / vercel | STORAGE_PRIMARY_MORNING_NOTE | E | 待核 | local |
| news.feed | primary / vercel | STORAGE_PRIMARY_NEWS_FEED | E | 待核 | local |
| news.feed.coverage | primary / vercel | STORAGE_PRIMARY_NEWS_FEED_COVERAGE | E | 待核 | local |
| ops.last_success_public | primary / vercel | STORAGE_PRIMARY_OPS_LAST_SUCCESS_PUBLIC | E | 待核 | local |
| ops.last_success_private | primary / vercel | STORAGE_PRIMARY_OPS_LAST_SUCCESS_PRIVATE | E | 待核 | local |
| target_prices.singleton | primary / vercel | STORAGE_PRIMARY_TARGET_PRICES | E | 待核 | local |
| valuation.singleton | primary / vercel | STORAGE_PRIMARY_VALUATION | E | 待核 | local |
| snapshot.brain | primary / vercel | STORAGE_PRIMARY_SNAPSHOT_BRAIN | E | 待核 | local |
| snapshot.portfolio_state | primary / vercel | STORAGE_PRIMARY_SNAPSHOT_PORTFOLIO_STATE | E | 待核 | local |
| snapshot.research | primary / vercel | STORAGE_PRIMARY_SNAPSHOT_RESEARCH | E | 待核 | local |
| daily_snapshot_log | primary / vercel | STORAGE_PRIMARY_DAILY_SNAPSHOT_LOG | E | 待核 | local |
| morning_note_log | primary / vercel | STORAGE_PRIMARY_MORNING_NOTE_LOG | E | 待核 | local |
| restore_rehearsal_log | primary / vercel | STORAGE_PRIMARY_RESTORE_REHEARSAL_LOG | E | 待核 | local |
| portfolio.tracked-stocks | primary / vercel | STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS | E | 待核 | local |

## 舊排程

依 `deploy/systemd/*.timer` 對應 service。替代狀態依施工單盤點，未登入正式機複查。其餘工作只列清單。

| Timer | 原入口 | 已裝替代 |
| --- | --- | --- |
| jcv-benchmark-lane-verify.timer | verify-benchmark-price-return.mjs | 無 |
| jcv-chips-correctness-gate.timer | chips-correctness-cron.mjs | 無 |
| jcv-collect-chips.timer | /api/cron/collect-chips | 無，本票交付 Node 入口，待安裝 |
| jcv-collect-close.timer | /api/cron/collect-close | 無 |
| jcv-collect-corporate-action-preannouncements.timer | collect-corporate-action-preannouncements.mjs | 無 |
| jcv-collect-daily-events.timer | /api/cron/collect-daily-events | 無 |
| jcv-collect-news.timer | /api/cron/collect-news | 無 |
| jcv-collect-target-prices.timer | /api/cron/collect-target-prices | 無 |
| jcv-compute-valuations.timer | /api/cron/compute-valuations | 無 |
| jcv-confirm-daily-report.timer | /api/cron/confirm-daily-report | 無 |
| jcv-daily-snapshot.timer | snapshot-worker.mjs | 無 |
| jcv-deep-scan.timer | deep-scan.mjs | 無 |
| jcv-finmind-health.timer | /api/cron/finmind-health | 無 |
| jcv-generate-daily-analysis.timer | /api/cron/generate-daily-analysis | 無 |
| jcv-holdings-price-index.timer | compute-holdings-price-index.mjs | 無 |
| jcv-morning-note.timer | morning-note-worker.mjs | 無 |
| jcv-podcast-snapshot.timer | podcast-cron-bootstrap.mjs | 無 |
| jcv-server-health.timer | server-health-report.mjs | 無 |
| jcv-warm-finmind-dataset@institutional.timer | /api/cron/warm-finmind-dataset?dataset=institutional | 無 |
| jcv-warm-finmind-dataset@margin.timer | /api/cron/warm-finmind-dataset?dataset=margin | 無 |
| jcv-warm-finmind-dataset@price.timer | /api/cron/warm-finmind-dataset?dataset=price | 無 |
| jcv-warm-finmind-dataset@shareholding.timer | /api/cron/warm-finmind-dataset?dataset=shareholding | 無 |
| jcv-warm-finmind-dataset@valuation.timer | /api/cron/warm-finmind-dataset?dataset=valuation | 無 |
