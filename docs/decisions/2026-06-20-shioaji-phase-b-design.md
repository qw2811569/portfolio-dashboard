# 永豐 Phase B 設計討論 — snapshot/MDD 改用 Shioaji 收盤(含上櫃)

## STATE packet (ground truth · read-only agent 不能 git log)
- branch: feat/chips-correctness-finmind-reconcile (HEAD 後續以 main 為準)
- 已 merged / 完成:
  - **#549 永豐 Phase A**: `scripts/shioaji/collect_close.py` 用 kbar 撈當日收盤 + prior-session previousClose → 寫 `api/_lib/close-price-store.js` hybrid blob `close-price/{date}.json`(basis=shioaji-raw, read-only, status=ok, markCronSuccess)。`api/close-price.js` 讀 `row.previousClose`。`src/lib/officialCloseOverlay.js buildOfficialCloseQuotes`(two-tier overlay+rescue)。權證/指數/債券濾除 + no-data 容忍(#536-538)。
  - Shioaji 一次 login 同時拿 TSE+OTC(resolve_contract,無 tse_/otc_ prefix 問題)。
- 現況(Phase B 要改的): snapshot/估值/MDD 走 **TWSE STOCK_DAY_ALL(只上市)** → 上櫃歷史報酬/MDD 不準。
- 鐵律: 盤後新鮮度 R1-R4(退回上一交易日,不顯示空/今天日期);Shioaji READ-ONLY(SHIOAJI_READONLY=true,不下單);股/張(close-price 是元/股,verdict/UI 張)。

## 我(Claude)的初步判斷(要你反駁)
- snapshot/MDD 估值改吃 `readClosePrices`(Shioaji,含上櫃)當主源,TWSE STOCK_DAY_ALL 當 fallback。
- 估值日 = 最近一個完整交易日(走 resolveLastTradingDay + walk-back),不抓 today-exact。
- MDD basis 不同源(Shioaji raw vs FinMind adjusted vs TWSE)→ **annotate metadata 不 filter**(Qwen 先前共識);除權息會讓 raw price 跳水誤判 MDD,要標 basis + 旺季前接 TaiwanStockPriceAdj。

## 要你(Codex)做(read-only,file:line)
1. 盤點現有 snapshot/MDD/估值 code path: `api/cron/jcv-daily-snapshot`? `scripts/`? 哪個檔算 snapshot、報酬、MDD?用什麼源(grep STOCK_DAY_ALL / readClosePrices / valuation)?
2. 我的「Shioaji 主 + TWSE fallback」哪裡會壞?(上櫃 Shioaji 真的有嗎?權證濾除會不會誤殺?除權息 raw vs adj 對 MDD 的具體 breakage 情境?)
3. MDD basis annotate vs filter 的具體實作點 + 最小改動範圍。
4. 反駁我至少 2 點 + 提你覺得我漏的觀察。
## 交付: `cat >>` append `## Codex Phase B 設計 R1` 到本檔(file:line + 反駁)。不開新檔、不 commit、不 `| tail`。

## Codex Phase B 設計 R1

### 1. 現有 snapshot / MDD / 估值路徑

- 沒有 `api/cron/jcv-daily-snapshot` 這個檔；目前 cron 入口是 `api/cron/snapshot-portfolios.js`、`api/cron/generate-daily-analysis.js`、`api/cron/compute-valuations.js` 分工。`api/cron/` 清單只有 `snapshot-portfolios.js`，沒有 jcv-daily-snapshot。
- portfolio snapshot 由 `api/cron/snapshot-portfolios.js:145-160` 建立；它的預設 `loadPrices` 是 `fetchAllStockDailyPrices(date)`，來源是 `api/_lib/twse-market-data.js:402-429` 的 TWSE OpenAPI `exchangeReport/STOCK_DAY_ALL`。`buildQuotesMap` 只吃 `row.closingPrice`，變成 `{ code: { price } }` (`api/cron/snapshot-portfolios.js:116-127`)；`buildPortfolioSnapshot` 再用 `normalizeHoldings(holdings, quotes)` 算 `totalValue/totalCost/pricedCount/missingPriceCount` (`api/cron/snapshot-portfolios.js:129-142`) 並寫 snapshot (`api/cron/snapshot-portfolios.js:208-209`)。
- MDD 不直接讀 TWSE / Shioaji / FinMind；它讀 portfolio snapshot blob。`calculateMDD` 先 `readPortfolioSnapshots` (`api/_lib/portfolio-snapshots.js:342-348`)，`readPortfolioSnapshots` 會讀 raw snapshots、bounded、再 forward-fill (`api/_lib/portfolio-snapshots.js:307-329`)；MDD 實際只用每個 snapshot 的 `totalValue` 做 running peak / trough (`api/_lib/portfolio-snapshots.js:356-428`)。`api/portfolio-mdd.js:24-52` 只把結果包給前端；`src/hooks/usePortfolioMdd.js:16-24` 只是 fetch API。
- backfill 另有一條舊路：`scripts/backfill-portfolio-snapshots.mjs:203-217` 從 holdings 自身的 stored price 做 quotes，`scripts/backfill-portfolio-snapshots.mjs:385-389` 再呼叫同一個 `buildPortfolioSnapshot`。所以只改每日 cron 不會修復既有 / 回補 MDD 的 price basis。
- valuation 有兩條，不要混淆：
  - `/api/valuation` 讀 `valuation-store` (`api/valuation.js:20-32`)；`api/cron/compute-valuations.js:38-80` 逐檔呼叫 `fetchHistoricalPerBandValuation`。該函式在 `src/lib/dataAdapters/finmindValuationAdapter.js:146-183` 同時抓 `TaiwanStockPER`、financials、revenue、`TaiwanStockPrice`，`src/lib/dataAdapters/finmindValuationAdapter.js:185-228` 用 FinMind price 的 latest close 當 `currentPrice` / `positionInBand`。
  - dossier/data-adapter 的 official valuation 已有上市/上櫃分流：TWSE `BWIBBU_ALL` 在 `src/lib/dataAdapters/twseValuationAdapter.js:61-70`，TPEx `afterTrading/peQryDate` 在 `src/lib/dataAdapters/twseValuationAdapter.js:73-92`，adapter export 在 `src/lib/dataAdapters/twseValuationAdapter.js:174-193`。這不是 `compute-valuations` cron 現在用的來源。
- Phase A 的 Shioaji close-price 路徑已存在但主要服務 UI quote overlay：`api/_lib/close-price-store.js:113-119` 讀 `close-price/{date}.json`，`api/close-price.js:49-94` 從今天往回找最近可用 snapshot，回 `{prices, asOf, isFallback, basis}`。`src/lib/officialCloseOverlay.js:108-181` 才做 UI quote 的 two-tier overlay + rescue；portfolio snapshot cron 尚未使用這條。

### 2. 「Shioaji 主 + TWSE fallback」會壞的點

- 上櫃 Shioaji：repo 證據支持有。`scripts/shioaji/collect_close.py:369-381` 明確依序查 `Stocks.TSE` / `Stocks.OTC`，`scripts/shioaji/collect_close.py:384-405` 對 contract 拉 kbars 並回 `exchange` / `previousClose`。但我這輪沒有 live login 驗證；這是 code-level 證據，不是即時券商驗證。
- `readClosePrices` 不是全市場字典，是 close cron 當時 tracked universe 的結果。`api/cron/collect-close.js:83-103` 從 active portfolio/tracked stocks 組 close universe，`api/cron/collect-close.js:398-431` 再扣掉 skipped instruments 後收集。若盤後才新增一檔上櫃股、或某 active portfolio 沒進 close universe，Shioaji snapshot 會缺該 code；TWSE `STOCK_DAY_ALL` fallback 又只補上市，不補上櫃，最後會落回 holdings stored price，MDD 仍不準。
- fallback 必須 same-date，不然會混交易日。`api/close-price.js:49-94` 能 walk back 到 resolved date；但 `fetchAllStockDailyPrices(date)` 使用 `STOCK_DAY_ALL` 並在 `api/_lib/twse-market-data.js:423-429` filter row.date == requestedDate。這個 endpoint 沒有真正的 date query；若 TWSE 已經捲到今天，要拿昨天做 fallback 通常會變空。Phase B 不能寫成「Shioaji 缺 code 就任意拿 TWSE 今天」；必須只 merge 同一個 valuation date，否則 snapshot 會混 Fri OTC + Mon listed。
- 權證濾除目前不靠 code range，而是 type + name heuristic。`src/lib/instrumentTypes.js:59-66` 排除權證/指數/債券但保留 ETF，`src/lib/instrumentTypes.js:75-91` 用 `認購|認售|權證|權証|[購售]\s*\d` 防漏。普通股誤殺機率低，但不是零；更常見的失敗是 upstream type/name 缺失讓權證漏進 Shioaji，然後變成 no-data skip 或 collector error。測試已鎖住權證排除與 ETF 保留 (`tests/api/cron/collect-close.test.js:193-228`)，也鎖住 mislabeled warrant by name (`tests/api/cron/collect-close.test.js:230-255`)。
- 現行 close cron 對 no-data 太寬容。`api/cron/collect-close.js:290-306` 把 `contract not found` / `no Close values` 當 no-data；`tests/api/cron/collect-close.test.js:303-347` 甚至用 type=股票 的 code 模擬 no-data 並要求 cron ok。對 UI overlay 這合理；對 MDD 主源則需要把 `noDataSkips/noDataSkipCodes` 帶入 portfolio snapshot metadata，否則真正上櫃股票缺資料會被靜默吃掉。
- 除權息 raw MDD 具體 breakage：假設持股 1,000 股，除息前 raw close 100，除息 10 元，除息日 raw close 90，經濟上若收到現金股利 10,000 元，總財富不一定跌；但目前 snapshot 只存 `totalValue`，不存 dividend/cash adjustment，`calculateMDD` 只看 `totalValue` (`api/_lib/portfolio-snapshots.js:363-381`)，會把 100,000 -> 90,000 算成 10% drawdown。若之後填權到 98，MDD 仍顯示 -10%，其實多數是 ex-div raw-price discontinuity，不是風險回撤。

### 3. Annotate metadata，不 filter 的最小實作點

- 最小改動不該先動 MDD algorithm；先讓 snapshot 寫下 basis。建議在 `api/cron/snapshot-portfolios.js` 新增 quote resolver：先 `readLatestAvailableSnapshot(date => readClosePrices(date), seedDate)` 取得 close-price snapshot；把 `snapshot.prices` 轉成 quote map `{ price: row.close, source: 'shioaji', basis: snapshot.basis || 'shioaji-raw', asOf: resolvedDate }`；再用 TWSE `buildQuotesMap` 只補 same resolved date 的缺口。`buildPortfolioSnapshot` 可加第五參數或 options，把 `pricing` meta 寫進 snapshot。
- snapshot metadata 建議長相：`pricing: { asOf, requestedDate, isFallback, primarySource: 'shioaji', primaryBasis: 'shioaji-raw', fallbackSource: 'twse-stock-day-all', fallbackBasis: 'twse-raw', sourceCounts, missingCodes, skippedNonEquity, noDataSkipCodes }`。這不破壞既有 `normalizePortfolioSnapshot`，因為它在 `api/_lib/portfolio-snapshots.js:72-79` 保留 unknown fields。
- MDD annotate 的最小點在 `api/_lib/portfolio-snapshots.js:342-428`：讀完 `snapshots` 後 scan `snapshot.pricing`，回傳 `basis: { mixed: boolean, sources: [...], bases: [...], unadjustedRaw: true, missingMetaCount }`。不要 filter 掉 ex-div / mixed basis snapshots，因為 `forwardFillSnapshots` 已經會補日 (`api/_lib/portfolio-snapshots.js:221-263`)，filter 會把真實下跌或資料缺口藏掉。
- API surface 要在 `api/portfolio-mdd.js:42-52` 轉送 `basis/pricing` metadata；前端 `src/hooks/usePortfolioMdd.js:16-24` 可先不改邏輯，讓 panel 有資料可顯示或供後續風險 gate 判讀。
- valuation 若要跟 Phase B 一起「估值現價」改 Shioaji，最小點不是 snapshot cron，而是 `src/lib/dataAdapters/finmindValuationAdapter.js:133-199`：保留 FinMind PER/financials/revenue，但 `currentPrice` 改成可注入 resolver，優先 Shioaji close-price resolved date，FinMind `TaiwanStockPrice` 只 fallback。回傳要加 `currentPriceSource/currentPriceDate/currentPriceBasis`，否則 number-line hairline 可能仍用 FinMind currentPrice。
- 歷史 MDD 若要重算，還要處理 `scripts/backfill-portfolio-snapshots.mjs:203-217` / `:385-389`。不然新 cron 只修 T+0 之後，舊區間仍是 stored price basis，MDD metadata 會長期 mixed。

### 4. 反駁 Claude 初判

- 反駁 1：`readClosePrices` 當主源可以修 snapshot 的價格輸入，但不能自動修「估值」。`compute-valuations` 的 `currentPrice` 現在來自 FinMind `TaiwanStockPrice` (`src/lib/dataAdapters/finmindValuationAdapter.js:173-191`)，`api/cron/compute-valuations.js:64-65` 會把這個 snapshot 寫進 valuation store。若不改 valuation adapter，抽屜/number-line 仍可能顯示 FinMind currentPrice，而不是 Shioaji close-price。
- 反駁 2：不能只說「TWSE fallback」。`STOCK_DAY_ALL` fallback 是上市-only 且實務上只像 latest endpoint；它不能可靠補 Shioaji resolvedDate 的歷史缺口，也不能補上櫃。正確 fallback 規則應是 same-date listed-only rescue；OTC 缺 Shioaji 時要顯式 missing/degraded，而不是用 holdings stored price 假裝成功。
- 反駁 3：`估值日 = resolveLastTradingDay` 這句目前沒有對應 helper。現有共用 helper是 `readLatestAvailableSnapshot`，而且它明確是 calendar walk-back / snapshot existence authority (`api/_lib/snapshot-walkback.js:40-57`)。若 Phase B 引入真正 exchange-calendar `resolveLastTradingDay`，要先決定它與 close-price snapshot resolvedDate 誰是權威；我建議 close-price snapshot existence 是 P0 權威，避免日曆說有交易但 Shioaji blob 還沒落地時寫空/今天日期。
- 反駁 4：`annotate not filter` 我同意，但僅 annotate 還不夠。若 MDD 被風險 gate 或報表當硬數字使用，API 至少要回 `unadjustedRaw/mixedBasis/missingMetaCount`，UI/報表可以顯示「raw close，未含除權息調整」。否則只是把 basis 藏在 blob 裡，使用者仍會把 raw ex-div drawdown 當真實回撤。

### 5. 我覺得漏掉的觀察

- snapshot cron 目前的 success marker 不代表價格新鮮；檔內註解已寫明 `markCronSuccess('snapshot-portfolios')` 只代表至少一個 portfolio snapshot 寫入，不保證 TWSE quotes fresh (`api/cron/snapshot-portfolios.js:217-225`)。Phase B 應該把 price coverage/freshness 與 cron write success 分開。
- close-price 是元/股，`normalizeHoldings` 直接 `price * qty` 算 value (`src/lib/holdings.js:97-117`)；如果任何 portfolio state 的 `qty` 實際上是張而非股，Phase B 會把 Shioaji close 接進去後放大 1,000 倍。這不是本輪證據顯示的 bug，但值得在 migration/test fixture 明確鎖住「storage qty 單位」。
- 若 portfolio 包含權證，Phase B 仍不會得到權證官方 close：close-price 明確排除權證 (`src/lib/instrumentTypes.js:59-66`)，`api/close-price.js:35-42` 也說 equities/ETFs only。MDD 若要完整覆蓋含權證 portfolio，需要另外的 warrant price source 或至少在 snapshot pricing metadata 標出 excluded instrument value share。

---
## Qwen hostile cross-exam 指示 (engage Codex R1, 非獨立)
你是 hostile QA。**先逐條 engage 上面 Codex R1**(同意/反駁 + file:line),再補你的。重點打:
1. Codex 反駁3:`resolveLastTradingDay` 不存在、權威該是 close-price snapshot existence(`api/_lib/snapshot-walkback.js:40-57` readLatestAvailableSnapshot)。同意嗎?若 Shioaji blob 未落地但日曆說有交易,寫什麼?(R1 鐵律:退回上一交易日,不空不今天)
2. Codex 反駁1:valuation currentPrice 來自 FinMind(`finmindValuationAdapter.js:173-191`)獨立於 snapshot。那 Phase B 到底要不要一起改 valuation?還是只改 snapshot/MDD 價格輸入、valuation 另開 phase?(scope 切割)
3. 除權息 raw MDD 假回撤(Codex §2 末):annotate `unadjustedRaw/mixedBasis` 夠嗎?還是 MDD 旺季前一定要接 `TaiwanStockPriceAdj`(memory podcast_return_methodology 也提)?哪個 input 會讓用戶看到假 -10%?
4. OTC 缺 Shioaji 時:Codex 說要顯式 missing/degraded 不可用 holdings stored price 假裝成功。同意?UI 怎麼誠實標(per 新鮮度 R4 不顯示空/更新中)?
5. backfill 舊歷史 MDD(`scripts/backfill-portfolio-snapshots.mjs`)要不要納入 Phase B scope?還是只 T+0 起?
反駁 Claude+Codex ≥2 點。READ-ONLY grep 證實。
### 交付:`cat >>` append `## Qwen Phase B hostile R2` 到本檔。file:line。不開新檔、不 commit、不 `| tail`。

---
## Claude 仲裁 + Phase B scope 定案 (R3 · 基於 Codex R1 · Qwen 因 DashScope content-filter 死, 改 Codex-as-substitute 於 implementation PR review)

Codex R1 糾正我 4 個假設, 全採納。基於其證據做以下 on-record 決策(protocol rule 3 書面仲裁):

### 決策 D1 · scope 切割: Phase B = snapshot/MDD 價格輸入, valuation 另開 Phase B2
理由: Codex 反駁1 證明 `compute-valuations` 的 currentPrice 來自 `finmindValuationAdapter.js:173-191`【獨立路徑】。一次改兩條 = 大 blast radius + 難 review。**Phase B 只改 snapshot/MDD 的 price 輸入(上櫃 MDD/報酬 accuracy 才是用戶要的 win); valuation currentPrice → Shioaji 列 Phase B2 followup。**

### 決策 D2 · 權威 = close-price snapshot existence (非 calendar)
理由: Codex 反駁3 — `resolveLastTradingDay` 不存在; 共用 helper 是 `readLatestAvailableSnapshot`(`snapshot-walkback.js:40-57`)。**snapshot cron 用 `readLatestAvailableSnapshot(d => readClosePrices(d), seedDate)` walk-back; Shioaji blob 未落地就往回退(R1 鐵律: 不寫空/今天)。** 不引入新 calendar helper。

### 決策 D3 · OTC 缺 Shioaji → 顯式 missing/degraded, 不用 holdings stored-price 假成功
理由: Codex §2 — `STOCK_DAY_ALL` fallback 只上市 + 實務上是 latest endpoint, 無法可靠補上櫃歷史。**fallback 規則 = same-resolved-date listed-only rescue; OTC 缺 → snapshot metadata 標 `missingCodes`/`degraded`, 不靜默落回 stored price。**

### 決策 D4 · ex-div raw MDD → annotate metadata + 上 API surface, 不 filter
理由: Codex §2末 + 反駁4 — raw close 除息日跳水會算成假 -10% drawdown。**snapshot 寫 `pricing:{primarySource,primaryBasis:'shioaji-raw',asOf,isFallback,missingCodes,...}`; `calculateMDD` 讀完 scan basis → 回 `basis:{unadjustedRaw,mixedBasis,sources,missingMetaCount}`; `api/portfolio-mdd.js:42-52` 轉送; UI 標「raw close 未含除權息調整」。不 filter(forwardFill 已補日, filter 會藏真跌)。** 接 `TaiwanStockPriceAdj` 調整價 = Phase B3(旺季前)。

### 決策 D5 · 歷史 backfill(scripts/backfill-portfolio-snapshots.mjs)= followup, 不在 Phase B
理由: Codex §1 — 只改 cron 修不了既有 MDD。**Phase B 只管 T+0 起; 舊區間 re-MDD 另開批次 job。mixed-basis annotate(D4)讓新舊 basis 可見。**

### 實作分工(Phase B build, 待 confirm-cron PR 收完接著做)
- snapshot cron quote resolver(Shioaji 主 + TWSE same-date listed rescue + pricing meta): Claude or Codex。
- MDD basis annotate(portfolio-snapshots.js + portfolio-mdd.js + UI badge): 看誰空。
- 全套 vitest + VM 手動觸發驗證(snapshot 落地看 pricing meta + 上櫃股有價)。
- Codex-as-hostile(Qwen 死)在 PR review 戴 hostile-QA 人格到 10/10。

**簽核**: Claude 仲裁定案如上。confirm-cron PR 收完 + deep-scan 這輪 triage 完, 接著 build Phase B(依 D1-D5)。
