# 盤後資料新鮮度契約（Post-Close Data Freshness Contract）

**日期**：2026-06-14
**狀態**：Adopted（三方稽核共識 · Claude synth + Codex infra + Qwen hostile + workflow 9-page sweep）
**觸發**：用戶（反覆第 N 次）「我們是盤後給使用者看，你們執著未來資料幹嘛？盤中還不給看幹嘛？所有頁面保持前一天收盤後最正確資料，假日就顯示週五收盤，等下一交易日盤後更新即可。你們很多頁面卡這個，我每次提，你們更新到一半就忘記。」
**稽核**：workflow `post-market-freshness-audit`（wf_fa94fd8c-02e，43 agents，9 頁，20 confirmed）+ `.tmp/post-market-freshness/codex-infra.md` + `.tmp/post-market-freshness/qwen-contract.md`。memory `feedback_post_market_data_freshness`（自動載入）。

---

## 1. 契約（R1-R6 · 可稽核）

持倉看板是**盤後工具**。每一頁有時間性的資料都要遵守：

- **R1 退回最新完整交易日，不抓 today-exact**：date resolver 必須 resolve 到「最新一個有完整收盤快照的交易日」。今天（Asia/Taipei）沒快照（週末/假日/盤前/cron 未跑）→ **往回走到上一個完整交易日**，不抓 today exact、不回 null。
- **R2 只給盤後完整資料，不給盤中半成品**：顯示前一個完整交易日的收盤後最正確資料；不可顯示盤中/即時/cron 跑一半的半成品。
- **R3 asOf 必填**：每頁/每區塊輸出明確 `截至 X/XX`；不同頻率的 metric（法人日/大戶週）分別標。
- **R4 空狀態僅限真正零歷史**：只有「完全沒有任何歷史快照」（新使用者）才顯示空狀態。今天/本期缺資料時**禁止**顯示空白 /「資料更新中」/「尚未產出」/「資料未齊」/ null——要退回上一個完整交易日。
- **R5 交易日曆單一權威**：交易日/假日判斷有單一可 import、跨年份的來源。不可每模組各自硬編或宣告「不偵測假日」。
- **R6 fallback 誠實標示**：退回或部分命中時，response 區分「完整快照命中 / 部分 live / 無快照」+ `isFallback`，不可把舊資料假裝成今天的新鮮資料。

## 2. 根因：為何「改一半就忘」（結構問題，非不認真）

1. **零個 canonical trading-day resolver** — 全 repo 無 exported `lastTradingDay`/`resolveTradingDay`。每頁各自 `todayStorageDate()`/`todayTaipeiIso()`/`new Date()` 硬抓今天，缺今天時三頁行為各異（chips 即時重抓 / morning-note 回 missing / daily 靠 history 陣列）。修 A 頁 B 頁照舊漂。
2. **零個 walk-back read primitive** — 唯一往回走的 `readRecentChipsSnapshots`（chips 專用、回整 list、服務 reconcile 非 UI）。其餘 store 都「讀 exact key 缺就 null」。
3. **交易日曆硬編封死在 cron 內** — `TW_EXCHANGE_HOLIDAYS_2026`（generate-daily-analysis.js:132）只 2026、無 export；`finmind-day-cache.js` / `overviewCompare.js` 明文「不偵測假日」。
4. **asOf 是 per-page bespoke** — chips 自己長了完整 asOf，其他頁各自 `new Date()` 補今天（CanonicalNewsSurface / DashboardPanel / ChipsPanel §1 kicker）。
5. **empty-state copy 寫死，無「今天缺 vs 從未有資料」分支** — 預設「缺=空」，在「今天缺但有昨天」誤觸發。

## 3. 共用基礎建設（治本 · 全站一條路徑）

> Codex 的關鍵洞見：**P0 用 snapshot-driven（快照存不存在 + 齊不齊），不用交易日曆** —— repo 沒有可信行事曆，且靜態行事曆也擋不了颱風臨時休市/上游延遲。「我們到底有沒有那天的完整快照」才是唯一可靠來源。tradingCalendar 是 P1 的精度強化。

| 元件                 | 檔案                                                                                         | 作用                                                                   | 階段                 |
| -------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------- |
| 通用 walk-back       | `api/_lib/snapshot-walkback.js` (新) `readLatestAvailableSnapshot(readFn, endDate, maxBack)` | 從 endDate 往回逐 key 讀，回 `{snapshot, resolvedDate, isFallback}`    | **P0**（不需行事曆） |
| asOf response 契約   | schema `{ resolvedTradingDay, isFallback, perMetricAsOf }`                                   | 所有盤後 API 統一回傳；chips 既有 `meta.snapshotDate/bigAsOf` 對齊     | **P0**               |
| 前端 asOf 顯示       | `<AsOfLabel>` / `<StaleDataNotice>` (新) + 「今天缺 vs 零歷史」hook                          | 統一渲染「截至 X/XX」+ 退回誠實標示；取代各頁 `new Date()` 自製 kicker | **P0**               |
| 交易日曆             | `src/lib/tradingCalendar.js` (新) `isTradingDay/next/previousTradingDay`                     | 抽出 + 擴充跨年份 TW 假日表                                            | **P1**               |
| trading-day resolver | `src/lib/tradingDay.js` (新) `resolveLastTradingDay(now,{tz,postCloseMinutes})`              | 全站 date resolver 統一呼叫                                            | **P1**（依賴行事曆） |

## 4. 修復清單（P0 先 · 每頁採用共用基礎建設）

- **P0 — morning-note 晨報**：`api/morning-note.js` resolver 改 walk-back（今天無 snapshot → 退回上一個完整交易日的 note + 回 `resolvedTradingDay`），不再回 `staleStatus:'missing'` 空卡。這是唯一真正「空白資料」違規。
- **P1 — asOf 撒謊類**（資料其實是昨天的，卻標今天/「剛剛更新」）：
  - chips §1 kicker：`formatKickerDate` 用 requested today，週末印「06/14 盤後更新」撒謊 → 用 `resolvedTradingDay`。
  - dashboard hero：硬印「資料剛剛更新 · {new Date()}」→ 用 `resolvedTradingDay` +「截至 X/XX 收盤」。
  - chips §3 focus：今天 snapshot 缺 focus → 退回上一交易日 focus + asOf（「尚未產出」只給零歷史）。
  - watchlist 現價、morning-note response：補 `resolvedTradingDay`/asOf。
- **P2（12 項）**：research 準度 chart、watchlist route-shell、各頁 `<AsOfLabel>` 補標、`Number(x)||0` 把缺資料假裝成 0 的點。詳 workflow synth。

## 5. 採用紀律（避免再漂 · 寫進 CLAUDE.md）

- 改任何有時間性資料的頁面 → **必走共用 resolver + walk-back + `<AsOfLabel>`**，禁止新增 `new Date()`/`todayStorageDate()` 直接當顯示日期。
- 為 morning-note/news/dashboard/watchlist/research 補 **asOf fidelity test**（對照 chips 已鎖的 `CHIPS-PAGE-SPEC.md:70`「非交易日 fallback 前一交易日」契約）。
- review 任何 UI PR 時，自問 R1-R6（尤其 R1/R4：今天缺資料時是退回上一交易日，還是顯示空/今天日期？）。
