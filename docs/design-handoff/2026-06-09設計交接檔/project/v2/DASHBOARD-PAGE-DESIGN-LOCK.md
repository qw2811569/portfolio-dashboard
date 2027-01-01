# DASHBOARD · 首頁 視覺契約 · LOCK

**Authority**:

- `UI-UX-SPEC.md` §「Dashboard」
- `docs/design-handoff/2026-06-09設計交接檔/project/v2/panes.jsx` (canonical RecapItem render)
- `hero.jsx` for the hero status caption

**Last reconciled**: 2026-12-26(Sat)（契約 5：admitted 無舊格式 claim 時照印比較標題、口徑行與四揭露且不印 subcopy；未 admitted 且 API 回傳不足 21 天的 alignedDayCount 時，大標下方顯示「已累積 N 天，要 21 天」，無 N 或滿 21 仍無比較寫原本那句）； 2026-12-23(Wed)（新增契約 11 判斷句與舊文字；契約 6、7：部分持股沒有當天報價時照印有報價的部分，並標涵蓋檔數與日期）； 2026-10-17(Sat)（#1478 R1：FinMind degraded 誠實文案契約候選；LOCK 先行，UI 另案且尚未驗收）； 2026-10-15(Thu)（PR-C 前置：新增契約 9「上緣」句子附註；LOCK 先行，UI 由 PR-C 落地）； 2026-10-10(Sat)（#1170 目標日期／來源目標契約，後續 PR 落地）； 2026-10-05（owner D3：新增契約 6 hero 四格小字說意義、契約 7 首頁不得承諾資料會補，依 Codex LOCK 複審 R2 改寫狀態定義與文案；UI 由後續 PR 落地）；2026-09-30（PR-HPI-6b：契約 5 生效，依其生效範圍刪除過渡期契約 4 與其 selector `dashboard-hero-composition-note`；契約 5 的比較可見條件改寫為自足定義，不再引用已刪的契約 4）
**Test**: `tests/design-fidelity/dashboard.test.jsx`
**Trigger**: BG drift-audit `wf_9535e63d` MED finding (RecapItem warn-tone painted in negative gray, breaking the brand-orange editorial accent rule).

---

## 必過的視覺契約

### 契約 1 · RecapItem top-border tone palette (MED)

**Source**: `UI-UX-SPEC.md:187` + `panes.jsx:46-49`

```js
const color = tone === 'warn' ? 'var(--cta-soft)' : 'var(--cta)'
borderTop: `2px solid ${color}`
```

**Hard rule**: every `DashboardRecapItem` top-border uses ONE of:

- `var(--cta)` (橘) — positive recap (`item.pnl >= 0`)
- `var(--cta-soft)` (灰橘 #B85522) — warn recap (`item.pnl < 0`)

**PROHIBITED**: `var(--negative)` / `C.down` / generic deep-gray on the recap border. Recap items are editorial accents that must stay tonally adjacent to CTA — a neutral gray flattens the brand voice.

The pct number color follows the same palette (pos → cta, neg → cta-soft).

**Selector**: `[data-testid="dashboard-recap-item"]` exposing `data-tone="positive" | "warn"`; the inline style.borderTop must contain `var(--cta)` or `var(--cta-soft)`.

### 契約 2 · 紅線 · NO red anywhere on the dashboard

**Source**: `UI-UX-SPEC.md` palette rule + `theme.generated.js:21`

> `--negative: #3c3c3c; /* 負值（不用紅，用深灰，去焦慮）*/ … **絕對不用** 紅綠對比、深綠、燙金。`

**Hard rule**: the hero PnL color, the recap pct color, and every dashboard chip / pill must be ∈ `{ C.cta, C.ctaSoft, C.down(=#3C3C3C), C.textSec, C.textMute, C.iron }`. NEVER literal red hex / `rgb(255, ...)` / `var(--danger)`.

**Selector**: scan `style.color` + `style.background` inline values; assert no red regex matches.

### 契約 3 · Hero status caption = 「資料已更新 · 截至 M/D 收盤」

**Source**: `hero.jsx:54`（原設計）· **2026-06-14 改寫** → `src/components/overview/DashboardPanel.jsx` hero status 改用 `<AsOfLabel>` 印 resolved 交易日

> ⚠️ **原「資料剛剛更新 · HH:MM」已被 2026-06-14 盤後資料新鮮度鐵律 R3 取代**（per `docs/decisions/2026-06-14-post-close-data-freshness-contract.md` · CLAUDE.md「盤後資料新鮮度」章）。
> 持倉看板是盤後工具：hero **禁止**用 client 時鐘印「剛剛更新 · HH:MM」假裝即時，必須標 close 資料的 as-of 交易日。週末 / 盤中 / 假日仍顯示「上一個完整交易日」。
> resolved date 來源 = `marketPriceCache.marketDate || marketPriceSync.marketDate`；server-today freshness 基準來源 = `/api/twse` 回傳的 `marketPriceSync.serverToday`。真零歷史（無 cache）時退化為純「資料已更新」不印日期，**不得退回 today**。

Hard rule: hero status 顯示 `資料已更新 · 截至 M/D 收盤`（盤中寫「截至 M/D 盤中」）（resolved 交易日的 `<AsOfLabel>`）；當 `asOfUpdateAvailability === 'temporarily-unavailable'` 時狀態只說一次 `暫時無法更新 · 截至 M/D 收盤`，禁止與「資料已更新」並存（2026-12-24 補 D-15）；「截至 M/D 收盤」需包在同一 `whiteSpace: 'nowrap'` 內避免手機折成直排。當 normalized `resolvedTradingDay < serverToday`（顯示的收盤日比 server 當天**舊**）且兩者都存在時，`<AsOfLabel isFallback>` 顯示 `· 停在前一交易日`。**禁止**出現 `資料剛剛更新` 或任何 client-clock `HH:MM` 時戳。資料待補時用 `資料待補 N 檔`。

**Selector**: `[data-testid="dashboard-hero-status"]` — 斷言 caption 含 `截至 M/D`、fallback fixture 含 `停在前一交易日`，且**不含** `資料剛剛更新`（`tests/design-fidelity/dashboard.test.jsx`）。

### 契約 5 · Hero 的相對判斷只吃 admitted HPI pair（PR-HPI-6 生效）

**生效範圍**：PR-HPI-6 merge 時生效；同一支 PR 刪除契約 4（過渡期揭露）與其 selector。PR-HPI-6 之前 hero 仍受契約 4 約束。

**Authority**：HPI decision §1.1、§1.3、§4、§5，v32，v33。§5 原文的「hero『今天漲跌正常嗎』」是過時 locator（該字串只在 unreachable 的 `src/lib/anxietyMetrics.js`）；hero 的相對判斷實際在 `src/lib/dashboardHeadlineEngine.js`，本契約鎖的是它。

**資料來源（唯一）**：`dashboardHeadlineEngine.resolveReturns` 在 `admitHoldingsPriceIndex(state).vsBenchmark.admitted === true` 時取 `portfolioReturnPct = vsBenchmark.portfolioReturnPct`、`marketReturnPct = vsBenchmark.benchmarkReturnPct`、`marketDate = vsBenchmark.latestDate`；否則兩者**同時 null**。下列來源全部移出相對路徑（逐來源一支 witness）：`DashboardPanel` 直傳的 `portfolioLatest.pct`／`taiexProxy.taiexPct`／`benchmarkReturnPct`；ready X1 的任何欄位；`marketSnapshot`／`report.marketSnapshot`／`report.marketContext` 的 `taiexPct`／`taiexChangePct`／`indexPct`／`portfolioFloatPct`／`portfolioTodayPnlPct`；`report.taiexPct`／`totalTodayPnlPct`／`todayTotalPnlPct`／`todayRetPct`；`todayTotalPnl`／`totalVal` 反推；`anxietyMetrics.extractZScoreFromDailyReport`。ROOT-B 的 benchmark 日期 guard 不再是相對判斷的閘門（admission 已含日期對齊），`portfolioLatest`／`taiexProxy` 只准用於「今日漲跌」單日非比較文案。`drawdown.admitted` 不影響 hero。

**「大盤」的定義**：hero 內「大盤」一律指 0050 價格報酬（canonical 讀數名「持股 vs 大盤（價格）」）。凡比較句出現時，同一 hero 內顯示口徑行（下）；比較句的市場主詞統一為「大盤」，不得用「指數」「市場」「盤面」（它們讀起來像加權指數）。PR-HPI-6 逐字替換 `HEADLINE_CANDIDATES`（12 個 key、19 句；其餘 3 句保留原文）：

| key            | 現行                                                   | PR-HPI-6                                                                                       |
| -------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| upWith         | 今天盤面給順風。／指數往上走。／市場把球傳過來。       | 今天大盤給順風。／大盤往上走。／大盤把球傳過來。                                               |
| upStrong       | 指數在前進。                                           | 大盤在前進。                                                                                   |
| upLag          | 指數漲得很漂亮。／盤面有給機會。                       | 大盤漲得很漂亮。／大盤有給機會。                                                               |
| upFlat         | 市場往前一段。／指數往前一點。                         | 大盤往前一段。／大盤往前一點。                                                                 |
| downWith       | 是誰跌得比盤還重。（highlight 比盤還重）／指數往下壓。 | 是誰跌得比大盤還重。（highlight 比大盤還重）／大盤往下壓。                                     |
| downSoft       | 指數摔得重。／今天盤面很硬。                           | 大盤摔得重。／今天大盤跌得重。（第二行「持倉沒有完全失守。」與 highlight「沒有完全失守」不變） |
| downOutperform | 盤面在降溫。／指數往後退。                             | 大盤在降溫。／大盤往後退。                                                                     |
| downFlat       | 指數往後一點。                                         | 大盤往後一點。                                                                                 |
| smallDownSmall | 盤面小退。                                             | 大盤小退。                                                                                     |
| flatOutperform | 指數沒什麼動。                                         | 大盤沒什麼動。                                                                                 |
| flatNeutral    | 指數在等方向。                                         | 大盤在等方向。                                                                                 |
| flatLag        | 指數沒有太大動作。                                     | 大盤沒有太大動作。                                                                             |

其餘句子（第二行、`upStrong` 第一句、`smallDownStrong`、`upSoftDown`）不改。subcopy：`missed`「的判斷今天沒有被市場買單」→「的判斷今天沒有得到價格支持」；`pending`「，相對大盤 {relative}」→「，持股價格相對大盤 {relative}」（`{relative}` 維持 `±x.xpp`）。

**口徑行與揭露（比較可見時必出、不可見時不出）**：可見條件只在 hero **實際顯示** HPI 比較句（候選比較標題或 claim subcopy）時成立：`showComparisonBasis = candidateHeadlineVisible || claimSubcopyMounted`（2026-12-24 補 D-13：首頁股價與大盤比較標題不因 FinMind 財報閘門被隱藏或替換），其中 `candidateHeadlineVisible = !engineIsConservative && Boolean(hpiComparison)`、`claimSubcopyMounted = !engineIsConservative && showHoldingsRowsInHero && !claimIsOld && Boolean(engineHeadline?.subcopy) && Boolean(hpiComparison)`（`claimIsOld` 同時涵蓋早於最後交易日與無具日期的舊格式 claim）；`hpiComparison` 只在 engine 以 admitted HPI pair 產出比較時非 null（保守標題時為 null）。所以兩者的前提含 `vsBenchmark.admitted`，但 `admitted` 本身不是可見條件。（此公式原載於已刪的過渡期契約 4，名為 `showCompositionNote`；PR-HPI-6b 起以本段為準。）

- 口徑行：「持股 vs 大盤（價格）｜大盤＝0050 價格報酬」（只看合計時寫「持股 vs 大盤（價格）」，不出現 0050）＋`<AsOfLabel>` 印 `截至 M/D`（`vsBenchmark.latestDate`）。
- 揭露：同一 hero 內四個可朗讀文字節點，依 §1.1 token 固定順序逐字：「只看持股價格」「不含股息、現金與入出金」「權證 {coverage.excludedWarrantCount} 檔不計入」「假設每日收盤後依當時持股換倉，不反映日內成交時點與成交價」。四個 token 必須恰各一次、順序正確；缺失、重複、未知或錯序，以及權證數缺或不是非負整數 → 不顯示任何比較 claim（走保守標題；admission 函式不驗 disclosures，由 hero 自己 gate）。不得自數、換寫、合併成一句、截斷、折疊或只在 hover 才見。
- 位置：`dashboard-poster-hero` 內、subcopy 之後。可換行；hero 允許自然增高；375px 真 viewport 與列印目視驗全文、順序、不橫溢、不蓋 CTA、不被 sticky UI 遮住。
- 無比較 claim 時口徑行與揭露都不顯示。

**保守標題（vsBenchmark 未 admitted）**：`buildConservativeHeadline` 改為 headline「今天先不跟大盤比」、highlight「先不跟大盤比」；大標下方 `[data-testid="dashboard-hero-comparison-note"]`（`subheadline` 與 `subcopy`）：當 `holdingsPriceIndex.status === 'ready'`、`data.status === 'ready'` 且 `index.alignedDayCount` 為 `0..20` 的整數時寫「已累積 N 天，要 21 天」；API 沒給 `alignedDayCount`（含 `null` 或讀不到指數），或 `alignedDayCount >= 21` 仍沒有比較時，寫「目前沒有可核對的持股價格與大盤（0050）比較。」（只看合計時不寫（0050），為「目前沒有可核對的持股價格與大盤比較。」）不得說「資料尚未齊全」「等資料更新」、哪一天會好或任何會自己恢復的承諾（freshness R4；暖機期長短無法保證）。`DashboardPanel` 在 engine 未回傳時的 `conservativeFallbackParts`（「今日先看資料完整度。不把未完成分析當結論。」）不含比較，維持。

**Selector**：`[data-testid="dashboard-hero-comparison-note"]`（未 admitted 時大標下方的累積天數或預設說明）、`[data-testid="dashboard-hero-comparison-basis"]`（口徑行）、`[data-testid="dashboard-hero-disclosure"]`（四個節點，`data-token` 依序為 `price_return_only`／`excludes_dividends_cash_and_flows`／`excludes_warrants`／`previous_close_rebalance`）。

**Test（PR-HPI-6）**：`tests/design-fidelity/dashboard.test.jsx`：
| 情境 | 預期 |
| --- | --- |
| admitted、有 claim（confirmed／mixed／missed／pending 各一） | 比較標題與 subcopy、口徑行、四揭露全文與順序 |
| admitted、有 claim，但那份報告早於最後交易日（契約 11） | 比較標題、口徑行、四揭露照印；不印 subcopy |
| admitted、無 claim | 比較標題、口徑行、四揭露照印；不印 subcopy |
| gate 橫幅顯示中 | 無 headline／subcopy／口徑行／揭露 |
| vsBenchmark `insufficient_history`／`benchmark_missing`／`period_mismatch`／hook loading／error | 保守標題逐字；API 給出不足 21 的 `alignedDayCount` 時大標下方印「已累積 N 天，要 21 天」，未給或達 21 印原本那句（只看合計時不寫（0050））；無口徑行、無揭露 |
| 未 admitted，但上列每個舊來源各自給數值 | 保守標題（逐來源一支） |
| admitted 但 `excludedWarrantCount` 缺／負數，或 token 缺／重複／未知／錯序 | 保守標題 |
| drawdown ready、vsBenchmark 不可用 | hero 保守，Overview 卡仍 ready（跨面 witness） |
| owner 與 9990 | 同一 `activePortfolioId` 路徑，fetch URL 帶各自的 id |
| 375px | 真 viewport 截圖目視 |
| 所有候選句 | 鎖 22 個完整 `{headline, highlight}` pair（19 句替換後原文＋3 句原樣），且不含「指數」「市場」「盤面」「對比大盤」 |

### 契約 6 · Hero 四格的小字說意義（owner D3）

**Source**：owner 決議 `docs/decisions/2026-08-29-redesign-owner-decisions.md` §D3（2026-08-30 回 **B：說意義**）。文案起點是 PR #1060 分支，經 Codex 對 LOCK 的複審（`.tmp/d3-lock/discussion.md` Round 2）逐句修過；那支 PR 的舊審查不沿用。

**角色**：四格（今日損益／持倉總值／近期命中／待處理）數字底下那行小字回答「**我看到這個數字，該想什麼**」——讀數的意義或使用限制；不說出處（舊：「即時報價推估」）、不說算法（舊：「3 / 5 中 · 含 2 日估算」）、不說組成（舊：「12 檔 · 個股 8 · ETF 3」，組成搬到持倉頁，見 HOLDINGS LOCK 契約 8）、不複述 label。自測：**把 label 遮住，這句話還說得出「該想什麼」嗎？** 文案不用第一人稱、不假設使用者身分；「我」與示範乙兩個組合（owner／insider-compressed）各自驗。

**共同前提（判定前先定）**：

1. 每格的 value 與小字取自**同一個** activePortfolioId 的**同一份**資料集，兩者用同一個判定結果；切組合時不得把舊組合的值或小字配新組合。
2. 資料狀態分三種，不得混用：**讀取中**（hydration／切組合讀取尚未完成）、**讀取失敗**、**已確認**。`[]`、`null`、`undefined` 本身不證明「已確認為空」。
3. **有效持倉**＝合法物件、`qty` 是有限數且 > 0。`qty = 0` 是已清倉、不算在市場裡的部位；`qty` 非法不算有效持倉、也不當成已清倉。
4. 持倉總值的 `pricedValue`（有當天報價部位的市值合計）與 `missingPriceCount`（沒有當天報價的有效持倉數）對**同一個有效持倉集合**計算，算法是四頁共用的 `src/lib/dayValuation.js`（規則見 NAV／HEADER 契約 4「當天報價的共用算法」）。存檔價與較舊的報價不算當天報價。
5. 今日損益取最新交易日有報價的那幾檔，**不因為少了幾檔就留白**；報價與每日報告的日期不同時取較新的那一天（as-of 照契約 3）；walk-back 完成仍沒有可用值才算「沒有數字」。有效值含 0；非有限值不算有效。
6. **資料接線是 UI PR 的前置工作**（Codex R1 D3-F1）：UI PR 必須由實際 portfolio 載入／切換入口，提供綁定 portfolioId 與資料版本的 holdings、成交紀錄及 analysisHistory 讀取結果（讀取中／成功／失敗）；成功空集合與讀取失敗不得在 composer 被壓成同一個 `[]`。單日讀數另帶完整性、適用歷史的選取結果與排除原因，stale-report／期間不匹配不得當零歷史。若現行入口缺此資訊，補 producer／composer 接線是本 UI PR 的前置工作；用 props fixture 驗表格之外，須從自然入口驗讀取延遲、失敗、成功空集合及兩組合切換。接線未完成不得宣稱契約 6 與 HOLDINGS 契約 8 已履約。

**Hard rule — 逐格逐狀態（實作逐字相同；`{N}` 照實填；判定由上往下、互斥，第一個成立的列決定）**：

**今日損益**

| 狀態                               | value    | 小字                                   |
| ---------------------------------- | -------- | -------------------------------------- |
| 讀取中或讀取失敗、且沒有已確認的值 | `—`      | 目前無法確認這格的數字，先別據此判斷。 |
| walk-back 完成仍沒有可用值         | `—`      | 沒有數字，不代表沒有變動               |
| 有可用值，但有持股沒有當天報價     | 帶號金額 | `{N} 檔沒有當天報價，沒算在裡面`       |
| 有可用值（含 0），全部有報價       | 帶號金額 | 沒賣掉的也算，數字是估的               |

**持倉總值**

| 狀態                                                          | value                           | 小字                                                                   |
| ------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------- |
| 讀取中或讀取失敗                                              | `—`                             | 目前無法確認持倉，先別據此判斷曝險。                                   |
| 已確認零有效持倉、且這個組合沒有任何成交紀錄                  | `0`                             | 這裡沒有部位，先上傳成交單                                             |
| 已確認零有效持倉、有成交紀錄（全部已清倉）                    | `0`                             | 目前沒有持倉部位，這格沒有市場曝險。                                   |
| `missingPriceCount > 0` 且 `pricedValue` 不 > 0（全部沒報價） | `—`                             | `{N} 檔沒有當天報價，不能用這格判斷完整曝險`（N＝`missingPriceCount`） |
| `missingPriceCount > 0` 且 `pricedValue > 0`（部分沒報價）    | `pricedValue`（只含有報價部位） | `{N} 檔沒有當天報價，沒算在裡面`                                       |
| `missingPriceCount = 0` 且 `pricedValue > 0`                  | 完整市值                        | 這些錢還在市場裡，會跟著漲跌                                           |

**「今天」只給當天的報價**：數字來自較早的交易日（休市、開盤前）時，「今日 P&L」「今日損益」與標題、副標、pull-quote 裡的「今天」都改印那一天的日期，例：「12/24 P&L」「12/24 損益」「12/24 賺最多的是…」；日期不明時寫「當天」。百分比的基準不分哪一天都寫「較前一交易日收盤」：週一或連假後，前一個收盤不是昨天的。用詞由 `quoteDayWord`（`src/lib/dayValuation.js`）決定。沒有數字（`—`）時 label 維持「今日損益」。

**涵蓋檔數**：hero 印今日損益時，同屏必有 `[data-testid="dashboard-pnl-coverage"]`，逐字「17/20 檔有報價 · 截至 12/22 · 3 檔沒有當天報價，沒算在裡面」（全部有報價時只有前兩段；日期用共用 `<AsOfLabel>`）。

**近期命中**（原 label「本週命中」改名：它算的是最近最多 5 個去重紀錄日，不是當週日曆窗。欄位定義：`rate`＝與 value 同源的命中率，規範化成有限 0–100 的百分點，0 有效；`consideredEntries`＝被選取的去重紀錄日數；`scoredEntries`＝能評分的紀錄日數；`assessmentTotal`＝逐項評分筆數；`fallbackCount`＝改取摘要 hitRate 的紀錄日數——**不是估算天數**；`days`＝`totalDays`，缺值時用 `scoredEntries`。合法計數是非負整數；缺值或非法不等於 0。value 一律由 `rate` 產生：有效時印四捨五入的 `{rate}%`，否則 `—`。外層另一個命中率數字不得配這裡的小字。）

| 狀態                                                                       | value     | 小字                                             |
| -------------------------------------------------------------------------- | --------- | ------------------------------------------------ |
| 沒有 details（`null`／`undefined`）                                        | `—`       | 這格沒有明細可以核對                             |
| 任何計數缺值或非法，或 `rate` 無效但 `scoredEntries > 0`                   | `—`       | 評分與比率無法核對，先別用這格判斷表現。         |
| `rate` 無效、`scoredEntries = 0`、`consideredEntries > 0`                  | `—`       | 有紀錄但無法評分，不能據此判斷命中表現。         |
| `rate` 無效、`scoredEntries = 0`、`consideredEntries = 0`                  | `—`       | 沒有可評分的紀錄，不能據此判斷命中表現。         |
| `rate` 有效、`days` 不是正整數（天數不明）                                 | `{rate}%` | 這個比率的樣本天數不明，先別據此判斷表現。       |
| `rate` 有效、`assessmentTotal > 0`、`fallbackCount ≥ days`                 | `{rate}%` | 評分明細與天數對不上，先別用這格判斷表現。       |
| `rate` 有效、`assessmentTotal > 0`、`0 < fallbackCount < days`、`days ≤ 2` | `{rate}%` | 樣本很少，也有缺逐項核對的天，先別當成穩定表現。 |
| `rate` 有效、`assessmentTotal > 0`、`0 < fallbackCount < days`、`days > 2` | `{rate}%` | 有些天缺逐項核對，先別把這個比率當成可靠結論。   |
| `rate` 有效、`assessmentTotal > 0`、`fallbackCount = 0`、`days ≤ 2`        | `{rate}%` | 只有一兩天的樣本，還看不出穩不穩                 |
| `rate` 有效、`assessmentTotal > 0`、`fallbackCount = 0`、`days > 2`        | `{rate}%` | 這是這幾天的結果，還不能當成穩定水準。           |
| `rate` 有效、`assessmentTotal = 0`、`fallbackCount = days`                 | `{rate}%` | 這個比率缺逐項核對，先別當成可靠結論。           |
| `rate` 有效、`assessmentTotal = 0`、`fallbackCount < days`                 | `{rate}%` | 算得出數字，但沒有可核對的細項                   |

（期間，Codex R1 D3-F2 原句：命中率讀數名為「近期命中」，期間為最近最多 5 個去重紀錄日；該格同屏顯示「最近 N 個紀錄日」與其 own resolvedTradingDay 的共用 AsOfLabel，不借 hero 的收盤日期。producer 同時回所選紀錄日的起訖與 scoredEntries；完整日序與評分口徑由可達的命中率詳情入口承接。小字仍不自行印時間，但不同期間讀數的同屏截至標示不受「as-of 只屬 hero」限制。）

**待處理**（計數＝動畫結束後的同一個有效計數；非有限值不是 0）

| 狀態                   | value | 小字                                                                                                                                                                                                                                                |
| ---------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 計數非有限（無法確認） | `—`   | 目前無法確認待處理的數量。                                                                                                                                                                                                                          |
| > 0                    | 計數  | 有 breakdown 時列出可點擊的細項（從買進跌 12% 以上 X 檔／有提醒 Y 檔／待驗事件 Z 件，分別導向 `holdings`／`events`）；若同時停損與有提醒的檔數 N > 0，另標「其中 N 檔兩樣都有」（2026-12-24 補 F1 修正三）；無 breakdown 相容顯示「今天先看這裡。」 |
| = 0                    | `0`   | 零不代表沒有風險；價格或成本不全時，也判不了虧損。                                                                                                                                                                                                  |

（2026-12-24 補 D-8：待處理只算觸發停損（從買進跌 12% 以上）、有寫提醒筆記、以及有未驗證（`tracking`）事件，不再把僅虧 1 元的持股或新目標價算進去；個股以代號去重。）

**退役文案（出現在可達文案＝紅）**：即時報價推估／先看持倉總值／需今晚補資料的部位（描述一個不存在的系統行為）／今天都已對齊／缺收盤價的部位不會算進來／提醒、目標價、未結事件或虧損／這幾天多半是估的／這個數字整段都是估的／今天先看這裡，其他的可以放著。

**時間**：小字不得自己印時間或日期（不得 `new Date(`、`todayStorageDate(`、`HH:MM`）。as-of 一律用共用 `<AsOfLabel>`：hero 的屬於契約 3；與 hero 期間不同的讀數（近期命中）在該格同屏另標自己的 as-of（見上）。

**Selector 與 witness**：每格小字有自己的 testid＝`<該格 value 的 testid>-helper`（`dashboard-today-pnl-metric-helper`、`dashboard-total-assets-value-helper`、`dashboard-weekly-hit-rate-value-helper`、`dashboard-attention-count-value-helper`）。測試**把 value 與小字當一組**驗：上面四張表的**每一列**至少 render 一次，斷言 value 與小字同時符合該列；另加 0／未知／非有限值、讀取中→完成的過場（不得錯配舊值）；「我」與示範乙各跑一次。只驗原始碼含新句不算。

**長數字防重疊（2026-12-26 補 · M-6）**：四格數值達 9 字元以上（如八位數損益 `+$12,646,600`）時依長度縮字級（14 字元以上允許換行），欄位容器設 `minWidth: 0`，避免 1280 寬時與右側持倉總值重疊。

### 契約 7 · 首頁不得承諾資料會補（盤後新鮮度 R4）

**Source**：`docs/decisions/2026-06-14-post-close-data-freshness-contract.md` R4 ＋ owner D3「缺資料的分支也要一起改」。

**Hard rule**：首頁不得承諾缺失的資料會由系統稍後補到，也不得以等待取代已可用的完整歷史。可以描述現有缺口、或指引使用者修正輸入（例：「請在成交單欄位補齊成本資料」不是系統承諾），但不能把未確認的原因當成事實。詞幹掃描（資料補齊中、資料更新中、尚未產出、資料未齊、稍後補、稍候、正在計算、還在算、今晚會補、今晚補、再補、「回來，再做判斷」、明天補、自動補正、還在補齊、等資料回來、等更新後）是**輔助檢查**；命中後依「是否承諾未來補件、是否取代已有適用歷史」作語意判定（例：「資料待補 N 檔」描述現有缺口，不算承諾）：掃 `DashboardPanel` 去掉註解後的原文，掃描前先斷言抓到的範圍非空；它不等於掃到所有可達文案（imported registry 的回傳、字串拼接都可能漏），所以下面四處另以 render witness 驗輸出與 as-of。「今晚先確認論述與資料是否完整」是使用者行動，不算違規。

| 位置                                                                           | 狀態                                                                                                                                                                                                                                | 文案                                                                                                                                                                       |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| hero 重點（`safeHeadlineText`）                                                | 2026-12-24 補 D-13／F1 修正一：FinMind 財報／營收未齊不再替換首頁價格標題；真實 FinMind 失敗橫幅獨立顯示於標題上方，標題逐字「財報／營收這次沒抓到（{原因}），跟大盤比不受影響。」，禁用「首頁 headline」「暫時不給」「避免幻覺」。 | 沿用 `v3HeadlineText` 或 `headlineText`（不替換為「重點還沒有把握」）。                                                                                                    |
| 風險行（只在 `showHoldingsRowsInHero` 時；insider 的 aggregate-safe 替代不變） | 已確認有負報酬持股                                                                                                                                                                                                                  | `{名稱}從買進到現在 {pct}% · 破壞條件：{invalidation}`；未寫破壞條件時為 `{名稱}從買進到現在 {pct}% · 還沒寫破壞條件，先確認買進理由。`（禁用「今晚」，2026-12-24 補 D-7） |
| 同上                                                                           | 讀取中或讀取失敗                                                                                                                                                                                                                    | 目前無法確認持倉，先別據此判斷風險。                                                                                                                                       |
| 同上                                                                           | 已確認零有效持倉                                                                                                                                                                                                                    | 目前沒有持倉部位可供查看。                                                                                                                                                 |
| 同上                                                                           | 已確認有有效持倉、沒有可用的負報酬部位、也沒有正市值部位（優先序：先負報酬句、再最大部位句，最後才這列）                                                                                                                            | 目前沒有可比較的有效持倉市值，不能據此判定沒有虧損。                                                                                                                       |
| hero pull-quote                                                                | 今日損益有值（含 walk-back 回退）：依當天逐檔損益排出，賺錢日列賺最多的、賠錢日列賠最多的，最多 3 檔；一檔都沒有就不印這一句                                                                                                        | 今天賺最多的是 {名稱}、{名稱}。／今天賠最多的是 {名稱}、{名稱}。                                                                                                           |
| 同上                                                                           | insider-compressed 組合、今日損益有值                                                                                                                                                                                               | 這個組合只看合計，不列個股。                                                                                                                                               |
| 同上                                                                           | 沒有可用的單日值、但大字是有依據的累積損益                                                                                                                                                                                          | 上方是累積損益，不能當成單日變動。                                                                                                                                         |
| 同上                                                                           | 單日與累積都沒有可用值                                                                                                                                                                                                              | 目前沒有可核對的完整單日損益，先別據此判斷單日變動。                                                                                                                       |
| 提醒行                                                                         | 讀數真的只計了部分持倉、且被排除的集合／數量已知                                                                                                                                                                                    | 有部位未計入這個損益讀數，先別把它當成整個組合的變動。                                                                                                                     |
| 同上                                                                           | 讀數不完整、但排除集合不可核對                                                                                                                                                                                                      | 先別把不完整的損益讀數當成整個組合的變動。                                                                                                                                 |

缺目標價不是損益被排除的原因，不得寫進上面兩句；若要提醒，另列評價資訊缺口。

**界線**：同一族的上游 registry（`src/lib/accuracyGateUi.js`、`src/lib/copyTokens.js`、`src/hooks/useUpstreamHealth.js`）跨多個面板、各消費端狀態不同，registry 本身的修改不在本契約（追蹤 issue #1063）。但（Codex R1 D3-F3 原句）首頁實際 render 的 AccuracyGateBlock、UpstreamHealthBanner 與其他 imported copy 皆受此契約；UI PR 須在首頁消費邊界提供無補件承諾的 adapter，或明定 #1063 的修復為 UI 完成驗收的先決依賴。

**必要 witness**：全價完整但日期回退／單日 null 但累積可用／單日與累積都未知／只有目標價缺失／確實部分缺價／`qty = 0`／headlineGate 被 dismiss 且所有數字 `—`；另含首頁 gate 的 quota-exceeded、api-timeout、fundamentals-incomplete、兩項服務錯誤合併的 UpstreamHealthBanner、gate dismiss 路徑（不得 mock 掉這些文案 producer）。每個 witness 驗輸出與 as-of，不只斷言原始碼含新句。

---

### 契約 8 · 估值上緣與待處理摘要的目標來源（#1170）

**Authority**：HOLDINGS LOCK 契約 9 的共用資格；本人 2026-10-10(Sat) 裁決。以下為後續讀側 PR 目標，非現行已完成聲明。

`dashboardHeadline`、`TodayPriorityList` 的 `todayPriorityRanking` 價格越界／stale-data 分類、首頁 attention 摘要凡依券商 target 產生「接近／到上緣」或新目標待處理訊號，必須使用同一合格 target 集合；未知、待釐清、過期或 PER 推估不可造成券商到價判斷。個人目標只有明確本人 origin 才走個人語意，不能以 legacy scalar 或 OCR 券商值代替。broker 統計與個人目標不得混叫「估值上緣」；個人來源只標「個人目標」。reference-only 不算待補目標或 stale-data，但獨立缺價、損益、alert 與事件摘要仍依原契約。`upperBound/highTarget` 雖在本輪 main 尚無已確認 producer，讀 consumer 仍須 gate，不能等 writer 啟用才補。

**今天該關注什麼排序與近 3 天新聞（2026-12-24 補 · D-12／D-3／F1 修正一）**：前三列嚴格先排種類（`stop-loss`、`broken-thesis`、`daily-move`、`target-breach`、`news-impact`），**種類之間不受部位大小影響**。同類排序：`stop-loss` 依累積虧損金額大到小；`daily-move` 依當日影響金額大到小；其他依部位權重。當停損有 3 檔以上且同時存在**沒有停損**的 `daily-move` 時，第三列保留給今天影響金額最大的那檔非停損 `daily-move`；沒有這種檔時第三列照排停損。停損股若當天也過大漲大跌門檻，證據後補「· {M/D 或 今天}{漲/跌} X.X%」。列出的停損數＋另外還有的停損數必須等於待處理停損總檔數（2026-12-24 補 F1 修正三 M1）。未列出的停損／大漲大跌於下方收成單行 `[data-testid="today-priority-overflow"]`（「另外還有停損 N 檔、大漲大跌 N 檔」，可點前往持倉；無則不顯示）。副標逐字「先看停損（賠多在前）與大漲大跌（影響金額大在前），再看越界與近 3 天消息」；收盤價整批未更新（`allQuotesStale`）時副標改「收盤價還沒更新，先不判停損」（2026-12-24 補 F1 修正三）。`daily-move` 必依 `holding.dayQuote.day` 標記日期：資料日等於台北今天寫「今天大漲／大跌」，否寫「M/D 大漲／大跌」，證據寫「漲跌幅 ±X.XX%」，缺資料日不列（2026-12-24 補 F1 修正三 M2）。目標價未補齊（`stale-data`）收成單行 `[data-testid="today-priority-stale-summary"]`，不得佔滿前三列；`insider-compressed` 計算全部去重項目之分類檔數，不露代號或名稱。`news-impact` 先從「名稱 代號」格式抽出代號，且只計入台北日曆今天到 3 天內（不含未來日與無日期）的新聞。

**Selector／oracle**：`[data-testid="dashboard-hero-status"]` 的截至日保留既有規則；後續新增 `[data-testid="dashboard-target-verdict"]` 以便核對實際 headline 目標判斷。只有未知報告時該目標判斷不存在；混合 fixture 只改未知數值不得改變 headline 的目標判斷。owner／示範乙與桌面／375px 各驗。不得用錯來源值先分類，再僅遮掉百分比。

共識若含owner-attested，該KPI／目標判斷同區顯示「含本人登錄 N 家」，N按實際貢獻distinct firm；prompt／print傳相同成分，不假稱全為機器核對。

---

### 契約 9 · 「上緣」句子說清楚是券商目標，不是高壓站（估值 v1）

**Authority**：`docs/decisions/2026-10-14-valuation-rulers-v1.md` §7：首頁頭條「估值上緣」（`src/lib/dashboardHeadline.js`）判斷的是券商目標參考，不是高壓站；本批不改演算法，但必須在畫面上誠實補充「這是券商目標參考，不是高壓站」。以下為後續 PR-C 目標，非現行已完成聲明。

**範圍**：`buildCompressedHeadline` 依券商目標產生的兩句——「整體估值有 N 檔已到上緣」、「整體論述仍穩 · 有 N 檔接近估值上緣」。目標來源資格仍照契約 8，本契約不改。

1. 這兩句任一句實際顯示時，同一個 hero 區塊、該句之後、不需點擊或 hover 就看得到的位置，逐字顯示「這是券商目標參考，不是高壓站」。桌機與 375px 都要；不能只放在 tooltip、`title` 或 `aria-hidden` 元素裡。Selector：`[data-testid="dashboard-target-note"]`。
2. 兩句都沒有顯示時，不顯示這句附註（不在其他標題後面亂掛）。
3. 不改演算法與「上緣」用字；首頁不得把這兩句稱為「高壓站」或拿 v1 站牌充當它的依據。
4. 附註可被讀屏讀到，且與該句同一個閱讀順序（緊接在後）。

**驗收 oracle**（PR-C）：附註有無以**最終 hero DOM／讀屏實際呈現的那一句**為準，不能只看 `nearUpperCount`／`aboveUpperCount`（`buildDashboardHeadline` 依 broken→above→near 優先序互斥回傳，retail 模式是固定口號，hero 也可能以 engine／gate 取代傳入句）。每列都要與最終 headline 文字同時斷言：

| fixture／最終畫面                                                      | 附註       |
| ---------------------------------------------------------------------- | ---------- |
| insider-compressed、broken=0、above=0、near>0，最終呈現接近上緣句      | 有         |
| insider-compressed、broken=0、above>0，最終呈現已到上緣句              | 有         |
| insider-compressed、broken=0、near 與 above 都>0，最終只呈現已到上緣句 | 有，僅一份 |
| near／above 都 0，沒有上緣句                                           | 無         |
| broken>0 且 near 或 above>0，最終呈現需要重看句                        | 無         |
| retail 且 near 或 above>0，最終呈現口號                                | 無         |
| gate／engine 取代上緣句，最終沒有上緣句                                | 無         |
| 上游資料或模式切換使上緣句消失                                         | 原附註移除 |

正例在桌機與 375px 真 browser render 驗：附註文字、與該句同一 hero、緊接其後的閱讀順序、非零尺寸、在 viewport 內、不被遮、讀屏可取得（375px 不得只靠 jsdom 或設定 viewport 數字）。來源資格沿用契約 8 的兩 persona 案例，不重寫統計演算法；`dashboard-target-note` 與契約 8 的 `dashboard-target-verdict` 用途不同，兩者都要與同一實際 headline 對上，本附註不取代契約 8 的「含本人登錄 N 家」。mutation：拿掉 near 分支的附註 → 紅；拿掉 above 分支的附註 → 紅；無上緣句時仍顯示附註 → 紅，且要以 broken、retail、gate／engine 取代三種反例殺掉「只看 count」的實作。

---

### 契約 10 · 首頁 FinMind degraded 誠實文案（#1478 · LOCK 先行）

**Source**：issue #1478、盤後新鮮度 R1–R6、本檔契約 3／7；共用文字 authority 為 [HOLDINGS 契約 12.1](./HOLDINGS-PAGE-DESIGN-LOCK.md#121-判定與逐字-oracle)。本契約先落地，UI 必須另支 PR；不是已實作宣告。

**畫面歸屬**：`usePortfolioDerivedData.dataRefreshRows` 經 runtime args／workflows／panels composer → `DashboardPanel` → `useUpstreamHealth(panel='dashboard')` → `resolveDashboardAccuracyGate` → hero 的 `AccuracyGateBlock`。hook 的 `staleCopy`／`degradedMessage` 目前沒有直接 renderer，不替這兩個欄位虛構卡片；此契約鎖的是可達的首頁 gate。本案不把 research tab 的 ChipsPanel 或其 `snapshotDate` 納入 FinMind 改動。

**觸發與資料界線**：沿用首頁現有 gate 是否顯示的條件，不因部分 dataset 失敗擴成新的全頁 gate。本輪失敗只有 quota／timeout／schema；每個失敗的 activePortfolioId × code × dataset，合法歷史、日期、值的選取及失敗分類均照 HOLDINGS 契約 12.1，不以 dossier 的第一筆 metadata 判全頁。首頁原 hero 收盤 as-of 仍由契約 3 管理；它不能替代 FinMind 各 dataset 的來源日，不因 FinMind failure 抹去合法的股價／HPI／其他健康資料。

以下每列的 **expected 訊息全文逐字等於指定 H 列**，含標點與原來源日 AsOfLabel；測試須在首頁 fixture 獨立寫死 expected，不從實作輸出生成。共用 fixture 原來源日 `2026-10-15(Thu)`，寫入／fetch／請求時鐘 `2026-10-17(Sat)`；DOM 日期為既有 AsOfLabel 的 `截至 10/15`，另核 full ISO prop。

| ID   | 觸發條件：本輪失敗／合法歷史／來源日 | expected（唯一文字 authority）                                                 | mutation → 必紅列                                        |
| ---- | ------------------------------------ | ------------------------------------------------------------------------------ | -------------------------------------------------------- |
| D-KQ | quota／有／已知                      | `FinMind 本輪查詢額度已用盡。沿用已保存資料。截至 10/15。本輪未取得資料。`     | 以 cache 寫入日取代來源日或 error 空 rows 清 base → D-KQ |
| D-KT | timeout／有／已知                    | `FinMind 本輪查詢逾時。沿用已保存資料。截至 10/15。本輪未取得資料。`           | 較舊 cache 蓋較新 base 或 timeout 說成 quota → D-KT      |
| D-KS | schema／有／已知                     | `FinMind 本輪回傳資料格式異常。沿用已保存資料。截至 10/15。本輪未取得資料。`   | schema 維持現行 api-timeout 預設 → D-KS                  |
| D-UQ | quota／有／未知                      | `FinMind 本輪查詢額度已用盡。沿用已保存資料。來源日期未知。本輪未取得資料。`   | cacheTs 補來源日 → D-UQ                                  |
| D-UT | timeout／有／未知                    | `FinMind 本輪查詢逾時。沿用已保存資料。來源日期未知。本輪未取得資料。`         | fetchedAt 補來源日或丟掉日期未知的合法值 → D-UT          |
| D-US | schema／有／未知                     | `FinMind 本輪回傳資料格式異常。沿用已保存資料。來源日期未知。本輪未取得資料。` | 用首頁 hero 日借代 dataset 日或 schema 當 timeout → D-US |
| D-ZQ | quota／無／不適用                    | `FinMind 本輪查詢額度已用盡。本機沒有可用歷史資料，本輪未取得資料。`           | 零歷史回接「前一版」→ D-ZQ                               |
| D-ZT | timeout／無／不適用                  | `FinMind 本輪查詢逾時。本機沒有可用歷史資料，本輪未取得資料。`                 | 零歷史換「資料更新中」→ D-ZT                             |
| D-ZS | schema／無／不適用                   | `FinMind 本輪回傳資料格式異常。本機沒有可用歷史資料，本輪未取得資料。`         | fallback metadata 非 null 就稱有歷史 → D-ZS              |

**PD-8 維護（候選修訂，待獨立簽）**：FinMind 週日 `[00:00, 07:00)` Asia/Taipei 維護（`finmind-maintenance`）不屬本契約三類失敗；首頁 hero 在失敗行同位置以 [HOLDINGS 契約 12.3](./HOLDINGS-PAGE-DESIGN-LOCK.md#契約-123--finmind-週日維護不是本輪失敗pd-8--2026-12-03--候選修訂待獨立簽) 的中性列與逐字訊息呈現，並沿用該契約的逐檔顯示限制。維護原因本身不得觸發 FinMind 失敗 gate。原有資料完整度或新鮮度 gate 如獨立成立，照原判定與文案顯示。

**Selector／驗收**：現有首頁 `[data-testid="accuracy-gate-block"][data-resource="dashboard"]`；後續每個失敗資料行及訊息 selector 沿用 HOLDINGS 契約 12.2（code／dataset 必須明確）。`tests/design-fidelity/dashboard.test.jsx` 後續補 D 九格、原值與來源日、未知日／零歷史的禁止句斷言。真首頁入口的 witness 必須經 client → hook → composer → useUpstreamHealth，不能只注入假 headlineGate；涵蓋 error 空／非空 rows、較舊 cache、新 base、不可比較日期、多股多 dataset 混合、健康／合法空結果對照、兩 persona 及切組合。所有資料即使不是今天仍按既有完整歷史顯示，不清空、不把錯誤變新成功。

首頁 `shouldCollapseBanners`／dismiss 不得繞過逐範圍真實狀態：折疊通知仍在同屏保留採用同一資料判定的失敗行；dismiss 後原資料旁的來源日期／未知日期與本輪失敗狀態仍可見，僅通知可隱藏，不改資料與確認資格。分別 mutation 成只印 generic banner／dismiss 後改 success，折疊／dismiss witness 必紅。本契約的 FinMind 三類字句在其顯示範圍取代契約 7 所述 registry 待修界線；#1063 其他 auth／model 文案仍另案，不概括宣稱已修完 registry。

**驗收界線**：code PR 對上述每列做對應 mutation，由另一方重跑留紅燈收據，並於 375×812、1280×900 兩 persona 真入口目視。這輪只改 LOCK；現有 fidelity／anchor gate 綠不代表本契約、browser 或新 UI 已驗收。不改 confirm reducer／chips 日期源。

---

### 契約 11 · 判斷句要有資料、舊文字要標日期（2026-12-23）

**判斷句**：首頁任何一句說「做對、撐住、順風、主力、信心」的話，都必須由同屏資料算出來；算不出來就不印。退役並禁止再出現：「看好利多剛兌現，主力沒收手」「你的部位在順風帶」「三檔權值補漲」「先不用急著重寫整個組合」「組合整體先撐住」、標題旁的信心百分比（78／86／92 是寫死的三個常數）、今日市場卡片依分類套用的盤面預測句。今日市場只印該則資料自己的內容，沒有內容就只印標題。

**累積損益三檔**（`.dashboard-recap-section`）：標題逐字「帳上賺賠最大的 {N} 檔：{a} 檔賺、{b} 檔賠、{c} 檔打平。」（為 0 的那一段不印；損益為 0 的持股歸「打平」，不算賺；2026-12-24 補 D-6），kicker「未實現損益，從買進算到現在 · 截至 M/D」。賺的排前面、打平居中、賠的排後面，各印「帳上賺 {金額} 元」／「帳上打平」／「帳上賠 {金額} 元」；使用者寫過買進理由才印理由。沒有當天報價的持股不進這一區。不得再稱「本週」：前端沒有逐檔每日齊全的損益，算不出一週。

**產生的文字**（AI 快評、晨報、hero subcopy）：每一段都要印自己的日期。固定格式晨報（具非空 `blocks`）與舊格式晨報同樣適用：日期取 `resolvedTradingDay || marketDate || date`。判斷新舊用這個日期；固定格式晨報印出來的「截至」用 `dataDate`。日期早於最後交易日時是舊文字：

- AI 快評與晨報各收成一行預設關閉的 `<details>`，放在頁尾，逐字「舊的 AI 快評 · 截至 M/D」「舊的晨報 · 截至 M/D」；沒有日期時寫「日期不明」。
- 舊格式晨報印出標題（`headline`）、去除 Markdown 符號後的摘要（`summary`／`lead`）與重點（`focusPoints`）；`holdingStatus` 只含股名／代碼、沒有任何 `conviction`／`pillarSummary`／`stopLossDistance` 的空列一律不印（D-16，2026-12-24 補）。舊格式晨報不可在未確認事件資料時硬寫「今天沒有需要特別留意的事件…」；僅當事件資料已明確查核且為空（且無摘要／重點）時才顯示，否則僅印標題／摘要／重點、不對事件下結論（D-17，2026-12-24 補）。
- hero subcopy 不印；比較標題與口徑行是當天資料，照契約 5 顯示。

**Selector 與 Test**：`dashboard-day-contributors`、`dashboard-ai-summary[data-old]`、`dashboard-morning-note-old`、`dashboard-old-text-toggle`；`tests/components/dashboardHonestText.test.jsx`。

### 契約 12 · 首頁合計旁除權息說明（第四批 C · 2026-12-26）

文案唯一來源為 `src/lib/exRightsNote.js`，沿用 `text-xs` / `C.textMute`，不加新顏色；**損益與報酬率一律不改**。

- 累積合計旁（有股息、有配股、有內容不知道、有成交日期看不懂；只印有的那幾段，以「；」連接；現金金額不知道仍算股息那一段；成交日期或股數看不懂的那一檔不標小標、不寫詳情、不計入前三段與今日）：`累積損益沒有算進 3 檔的股息；2 檔配過股，股數要自己加；1 檔除權息內容不知道；1 檔成交日期看不懂，除權息沒有標。`
- 今日損益旁（畫面資料日剛好有持股除權息）：`1/4 有 1 檔除權息，這天的漲跌可能含除權息。`
- 缺檔、API 失敗、或某市場缺 `from`／`from` 晚於起算日隔天：`除權息資料還沒收到，累積損益可能少算股息。`
- 某市場 `through` 早於畫面資料日前一個交易日：`除權息資料只到 12/28，之後有沒有不知道。`
- 起算日 `null`（含非 `me` 自建組合，前端直接決定、不發請求）：`不知道從哪天算起，除權息沒有標。`
- 只看合計組合（固定顯示，不看資料、不發伺服器請求；今日損益旁不印）：`累積損益沒有算進股息和配股。`（禁出現代號、名稱、幾檔、每股幾元）

### 契約 13 · 今日優先清單空狀態缺漲跌揭露（PD-107 · 2027-01-02）

- `TodayPriorityList`（`todayPriorityRanking`）在沒有觸發任何優先項目而顯示空清單時，若有持股因缺漲跌資料無法判斷單日異動（`missingDailyMoveCount > 0`），於空狀態旁多印 `[data-testid="today-priority-missing-change-note"]`：「另有 N 檔缺漲跌資料，沒有列入」；0 檔缺漲跌資料時不印，畫面維持原樣。

---

## 紅線（do NOT do）

1. **No `C.down` on recap border** — warn-tone is `cta-soft`, not generic gray.
2. **No red anywhere** — palette is brand-orange + grays only.
3. **No literal hex hardcodes** — use theme tokens.
4. **No provenance／method／composition in the hero helper**（契約 6）— the small line says what the number means.
5. **No backfill promise**（契約 7）— missing data is said as missing, never as「coming later」.

---

## Refs

- Decision: `docs/decisions/2026-06-11-design-fidelity-gate.md`
- Owner D3: `docs/decisions/2026-08-29-redesign-owner-decisions.md` §D3；文案來源 PR #1060
- BG audit: `docs/decisions/2026-06-11-bg-audit-followups.md` PR-E
- Canonical: `docs/design-handoff/2026-06-09設計交接檔/project/v2/panes.jsx:46-49`
