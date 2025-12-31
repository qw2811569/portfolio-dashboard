# 週報素材頁（api/report）的持股估值截至日 — freshness R1/R3/R5/R6 落地（server 面）

- **日期**：2026-09-08(Tue)
- **狀態**：Adopted（server 面；client 週報匯出同 class 另案 #1103，本檔**不**宣稱 semantic-class closure）
- **觸發**：08-21 稽核 P1（`docs/audits/2026-08-21-holdings-product-security-correctness-audit.md` §api/report）：頁面只印生成日期，持倉數字用前端烙進 holdings.json 的價格，server 不知道那是哪一天的收盤；週末／盤前把上一交易日部位包成當日素材。`docs/decisions/2026-07-30-primary-account-singleton-boundary.md` 也記「尚未實作」。
- **契約**：`docs/decisions/2026-06-14-post-close-data-freshness-contract.md` R1（退回最新完整交易日）、R3（asOf 必填）、R5（交易日曆單一權威）、R6（fallback 誠實標示）、R4（空狀態限真正零歷史）。

## 1. 裁決

1. 這頁能誠實印的市場日期只有一個：**用來重定價的 close-price 快照的交易日**。走 `getTaipeiClock` → `resolveLastTradingDayKey`（R5）→ `readLatestAvailableSnapshot`（R1，maxBack 16）。週末 resolve 到週五＝正常、不標；要求的交易日沒快照才 walk-back 並標「退回上一完整交易日」（R6）。
2. **不宣稱與首頁同口徑**：首頁用 TWSE/FinMind＋Shioaji overlay 的複合報價（`src/hooks/useMarketData.js:187-218`、`src/lib/officialCloseOverlay.js:302-336`），本頁以 `shioaji-raw` 重定價並明印口徑；持股清單本身沒有日期，頁面明印「持股清單資料日：未知（依最後同步）；本頁為該清單按上述收盤價試算，可能與首頁複合報價口徑不同」。
3. 烙印的 `price/value/pnl/pct` 一律清空再重算；缺價走 missing-price boundary（`src/lib/holdings.js` priority-3 由 value/qty 反推的路也一起清掉，舊值不得復活）。
4. 權證／指數／債券不在 close 快照內（`api/close-price.js:45-47`）：只印身分（name/code/type/qty/cost），現價／市值／損益／報酬不印、不計總覽，文案「此來源不涵蓋；市場日期未知」。覆蓋率 N/M 只數 close-eligible 持股；`meta.errorCount>0` 或 N<M → `partial`。
5. 無法證明估值日（`window-exhausted`／`read-error`／`invalid-snapshot`／`invalid-request`）：**預設 200**，首屏 `role="alert"`「無法證明資料截至日（狀態…；要求交易日…；掃描…）；本頁不印估值數字」，持股只列身分，策略大腦／事件／近 7 日分析照常（它們各自帶日期）；`?strict=1` 才 503。header `x-report-data-status: ok|partial|not-needed|window-exhausted|read-error|invalid-snapshot|invalid-request` 給機器。空 holdings 不呼叫價格來源（R4）。
6. storage 寫入時刻不是資料日：`cacheUpdatedAt` 可能等於這次讀取時 hybrid store promote 的時間（`api/_lib/hybrid-store.js:918-925,1204-1213`），改印「持股資料儲存層觀測時間（非市場截至日）· source=…」。
7. 生成時間用 `getTaipeiClock`＋`formatTaipeiClockHHMM` 印 `YYYY-MM-DD(週X) HH:mm Asia/Taipei`；舊 `new Date().toLocaleDateString('zh-TW')` 在 VM（TZ 未設）台北 00:00-08:00 會印前一天。

## 2. 鐵律 11 五欄

- **INVARIANT**：有時間性資料的輸出面必標「資料截至 X」，X 只能來自 canonical resolver＋walk-back 認證的快照日，不得用生成時刻或 storage 時刻冒充；退回必標；無法證明 → 不印估值數字。
- **DISCOVERY**（`rg -n "toLocaleDateString\('zh-TW'\)|生成日期|生成時間|new Date\(\)\.toLocale" api src scripts --glob '!*test*'`，逐 hit 處置）：
  - `api/report.js:246,250` — 本檔關。
  - `api/research.js:748,858,937,1161,1193,1220` — 生成當下日期（無 timeZone）當研究紀錄 `date` 並餵 prompt「今天是」，輸出含部位價格 → **同 class 未關**，#1105。
  - `api/analyst-reports.js:85-89 formatPublishedAt` — 格式化既有發布日（不是生成日冒充資料日），不同 class；缺 timeZone 併入 #1105 順手改。
  - `src/lib/promptTemplateCatalog.js:391-401`、`src/hooks/useWeeklyReportClipboard.js:63-95`、`src/lib/weeklyReportExport.js:355-360,557-562`、`src/lib/weeklyPdfBuilder.js:281-299,346-369` — client 週報匯出，同 class **未關**，#1103。
  - `scripts/generate-gap-report.js:203` — 開發用報告，非產品面。
  - `src/hooks/*/toSlashDate`（trade capture／event review／daily analysis／stress test）— 使用者動作時間戳，不是資料日。
- **SURFACES**：`readBrainObjectWithMeta(LEGACY_HOLDINGS_KEY)` → `repriceHoldingsForReport` → `normalizeHoldings` → `aggregateHoldingMetrics`／`getHoldingDisplayMetric` → HTML 總覽／明細／排行。
- **BOUNDARY_MATRIX**：B1 今日有快照；B2a 週六（非 fallback）；B2b 週一盤前（fallback）；B3 假日簇（06-19 端午）；M1 假日 key 陷阱；B4 window-exhausted（200 且策略大腦／事件／近 7 日各自內容存活／strict 503 全無）；B4b 未估值清單仍印身分＋成本；B5 degraded 無 local（read-error，停在第一筆）；B5b degraded 有 local（last-known-good）；B6 缺一檔；B7 權證；B7b 全權證（不碰價格源、分類清單含成本與理由）；M3b trap（缺 close 時舊 value 不得經 value/qty 復活）；B9 VM TZ=UTC；B10 空 holdings；B11 collector errorCount；remote-GCS：read-time schema 驗證、`payload.date ≠ key` → `invalid-snapshot`。
- **MUTATION_EVIDENCE**（Codex R3 實跑；Codex R5 獨立復驗 M1..M11，原文 `.tmp/report-asof/discussion.md` Round 6）：M1 拿掉 resolver → M1 trap 紅；M2 fallback 不標 → B2b 紅；M3 不覆蓋烙印價 → B1/B6 紅；M3b 只清 price 不清 value → **B1 綠、B6／M3b trap 紅**（牙在缺 close 那條，不在 B1）；M4 exhausted 仍估值 → B4 紅；M5 生成時間去 timeZone → B9（`vi.stubEnv('TZ','UTC')`，`getTimezoneOffset()===0` 確認）紅；M6 缺價不列 → B6 紅；M7 權證進 aggregate → B7 紅；M8 `valuationUsable` 改 priced>0 → remote-GCS dual-missing 紅；M9 讀取時不驗 payload.date → 錯日 witness 紅；M10 拿掉 `assertClosePricePayload` → remote-GCS 缺 `ts/exchange` witness 紅（header 退化成 `ok`）；M11 全權證不建 exclusions → B7b 紅（`not-covered` 理由消失）。

## 3. 檔案

`api/report.js`、`tests/api/report-data-asof.test.js`、`tests/api/report.remote-gcs.test.js`（既有案例補 `seedTodayClose`；write-time 契約翻成三項分軸）、`package.json`（`check:report-valuation-asof-contract` 接 `verify:local:static`）。討論：`.tmp/report-asof/discussion.md`。

## 4. 誠實邊界

- hybrid store 只在寫入時驗 payload（`api/_lib/hybrid-store.js` readWithMeta 不跑 assertPayload）；本頁在讀取時自驗 schema 與 `payload.date === key`，不符 → `invalid-snapshot` 不估值。這是本頁的防線，不是 store 的；store 端讀取驗證另案。`assertClosePricePayload` 是 required-field validator 不是 exact-shape：合法歷史 payload 的 top-level `meta`／`errors`、其他多餘欄位與 price-row 額外欄位不會被拒（Codex R5 hostile 實跑：字串 `close:"1010"` 被正規化為 1010 照印）。
- 全非 close 類型（例如只有權證）的組合：不碰價格來源、無市場日期、只印身分＋成本＋理由。
- 本頁的總市值可能與首頁不同（口徑不同），頁面明印。
- 持股清單日期仍未知；要真正的「組合截至 X」需 producer 在 holdings 寫入時 stamp 部位日期，另案。
- client 週報匯出（#1103）未修前，使用者從前端匯出的素材仍會把生成日當資料日。
