# HOLDINGS · 持倉 視覺契約 · LOCK

**Authority**:

- `holdings.jsx` (canonical render) at `docs/design-handoff/2026-06-09設計交接檔/project/v2/holdings.jsx`
- `HOLDINGS-PAGE-SPEC.md` §0-7

**Last reconciled**: 2027-01-02(Sat) by Antigravity（PD-107 契約 14 補持倉篩選列集中度排除提示 `concentrationCoverage.note`）；2027-01-01(Fri) by Antigravity（契約 14 法人動向補近 5 個交易日不齊時不算累計文案與 FlowBars 禁自加規則）；2026-12-24(Thu) by Antigravity（F3 修正一 #10：抽屜空態對齊 F2 改為「最近幾次收盤分析還沒提到這檔。」）；2026-12-24(Thu) by Antigravity（F3 P-13：移除抽屜空白時虛假「會自動觀察／驗證／放進觀察」句子與永遠空白的「論述支柱」區段；買進理由空白時顯示「還沒寫買進理由。」並將按鈕改為「去寫買進理由 →」）；2026-12-24(Thu) by Antigravity（契約 9 補合格統計顯示、30/90 天門檻、不觸發提醒與頂部偏舊標籤規則）；2026-12-24(Thu) by Antigravity（契約 14 補舊價截至日、停損未判檔數、多檔停損牌子、H-17 收盤價同步失敗、H-2 清單篩選總計、P-7 法人日期、P-16 抽屜新聞排序日期連結；契約 10 補 P-17 舊聞重抓與更新日標示）；2026-12-23(Wed) by Claude（新增契約 14 頁首摘要的涵蓋檔數與標題句）；2026-10-24(Sat) by Codex（#881：新增契約 13 持倉補齊細節；LOCK 先行，code 待本 LOCK 合併後另 PR）；2026-10-24(Sat)（#1128：契約 10 補歷史事件的 coverage 適用界線；LOCK 先行，code 等本 LOCK 合併）； 2026-10-17(Sat)（#1478 R1：FinMind degraded 誠實文案契約候選；LOCK 先行，UI 另案且尚未驗收）； 2026-10-15(Thu)（PR-C 前置：契約 11 第 4 點補壓力測試原因文字與 selector；LOCK 先行，UI 由 PR-C 落地）； 2026-10-14(Wed)（估值三把尺 STANDARD-v1：新增契約 11 估值數線，契約 9 補「數線不畫券商 marker」；LOCK 先行，引擎與 UI 依 `docs/decisions/2026-10-14-valuation-rulers-v1.md` 後續 PR 落地）； 2026-10-12(Mon)（#1128：新增契約 10 詳情新聞空態；LOCK 先行，UI 另案）； 2026-10-10(Sat)（#1170 目標日期／來源目標契約，後續 PR 落地）； 2026-10-05（owner D3：新增契約 8 持倉頁頂部的類別分佈，依 Codex LOCK 複審 R2 改成實際可達的掛載位置；UI 由後續 PR 跟 DASHBOARD 契約 6 一起落地）；2026-06-11 by Claude against the chips-v2.1 bundle (`MLQPq0Mb9HAaqEtvljhmGA`) — same handoff bundle, holdings.jsx unchanged from prior version.
**Test**: `tests/design-fidelity/holdings.test.jsx`
**Trigger**: BG drift-audit `wf_9535e63d` (2026-06-11) surfaced 1 surviving HIGH drift (signal pill faded vs solid) plus 8 false-positives that need spec-anchoring for future audits.

---

## 必過的視覺契約

### 契約 1 · Signal pill = SOLID tone bg + bone-soft text (HIGH)

**Source**: `holdings.jsx:565-578` + `HOLDINGS-PAGE-SPEC.md §4.1.3`

```jsx
<span
  style={{
    fontSize: 10,
    padding: '2px 8px',
    borderRadius: 999,
    background: h.signal === 'cut' ? 'var(--negative)' : 'var(--cta)',
    color: 'var(--bone-soft)',
    letterSpacing: '0.05em',
  }}
>
  {h.tag}
</span>
```

**Spec text** (§4.1.3): 「訊號 pill：fontSize 10、padding 2px 8px、bg 由 signal 決定（cut→紅、其他→橘）」

**Hard rules**:

1. `background` MUST be a **solid** CSS variable: `var(--negative)` for cut signal, `var(--cta)` for all others. **PROHIBITED**: alpha wash (`alpha(C.negative, '10')` / `alpha(C.cta, '16')`).
2. `color` MUST be `var(--bone-soft)` (light text). **PROHIBITED**: tone-colored text (`C.negative` / `C.ctaSoft`).
3. **NO border** — the design is a flat solid pill, not a bordered chip. `border: none` (or no border style at all).
4. `padding: '2px 8px'` exactly. **NOT** `3px 8px`.
5. `borderRadius: 999`, `fontSize: 10`, `letterSpacing: '0.05em'`.

**Selector**: `[data-testid="holdings-signal-pill"]` exposing `data-signal-tone="cut" | "default"`.

**Why this matters**: per spec the pill is an editorial "stamp" announcing the row's signal state. A faded alpha wash makes it blend into the row and lose the editorial impact. Tone-colored text on tone-washed bg also reads as cosmetic decoration instead of a callout.

### 契約 2 · Left color bar tone palette (HIGH)

**Source**: `HOLDINGS-PAGE-SPEC.md §4.1.1` (table)

| `tone`    | Condition                     | Color              |
| --------- | ----------------------------- | ------------------ |
| `up`      | `pnl > 0`                     | `var(--cta)`       |
| `down`    | `pnl < 0 && signal !== 'cut'` | `var(--negative)`  |
| `warning` | `pnl < 0 && signal === 'cut'` | `var(--cta-soft)`  |
| `flat`    | `pnl === 0`                   | `var(--bone-deep)` |

**Hard rule**: tone resolver maps these 4 cases exactly. `warning` is the trickiest — a stop-loss-broken position uses `cta-soft` (warm caution), NOT `negative` (which generic loss already uses). Mis-mapping flattens the signal.

**Selector**: `[data-tone]` on the `.bar` element.

### 契約 3 · Row is a LIST row, NOT a card grid (HIGH)

**Source**: `HOLDINGS-PAGE-SPEC.md §0.4` 紅線:

> ❌ 不要把 row 改成卡片格狀（卡片格會破壞「一份清單」的編輯氣質）

**Hard rule**: row container uses `display: grid` with **explicit column template** of `[bar] [code] [name-meta] [sparkline] [pnl] [chev]`. **PROHIBITED**: `repeat(auto-fit, minmax(260px, 1fr))` or any masonry/card-grid pattern at row level (it IS allowed inside the expanded RowDetail per §5.1, but not on the row itself).

**Selector**: `[data-testid^="holding-row-"]` style.gridTemplateColumns must contain pixel widths, not `auto-fit`.

### 契約 4 · Expanded panel has exactly 3 columns (HIGH)

**Source**: `HOLDINGS-PAGE-SPEC.md §5.1 + §5.5`

> ❌ 不要加 5 個資訊欄位（保持 3 個——成本/市值/AI 觀察）

**Hard rule**: expanded RowDetail uses `display: grid` with `auto-fit, minmax(260px, 1fr)` (§5.1) collapsing to single column on mobile (§7.4), but **never** 4+ columns conceptually. Three content slots: (a) PricePositionBar 成本 vs 現價, (b) 市值佔比, (c) AI 觀察 spans full width.

**Selector**: `[data-testid="holding-editorial-expanded-..."]`. Sub-cells with `data-expanded-slot="price-position" | "value-share" | "ai-observation"`.

### 契約 5 · One-action rule on the row (HIGH)

**Source**: `HOLDINGS-PAGE-SPEC.md §5.5`

> ❌ 不要加 6 個按鈕（「立即下單」「設提醒」「分享」…）
> ❌ 不要加「編輯買進論述」（這在抽屜內 Layer 3）

**Hard rule**: the only button rendered in the expanded row is the **「展開完整詳情 →」** CTA that opens the drawer (Layer 3). **PROHIBITED**: 寫理由 / 編輯論述 / 設提醒 / 分享 chips or buttons on the row itself.

**Selector**: count of `<button>` inside `[data-testid="holding-editorial-expanded-*"]` must be ≤ 1.

### 契約 6 · `.serif` className on the holding name (LOW + spec-quirky)

**Source**: `holdings.jsx:560-562` + `HOLDINGS-PAGE-SPEC.md §4.1.3`:

> 名稱 `.serif` className（自帶 weight 900）

**Note**: per design-system, `.serif` actually resolves to a bold Chinese sans-serif (`Noto Sans TC 900`). The class name is misleading; trust the resolved style. Holding name MUST keep the `.serif` className so global typography rules apply.

**Selector**: `[data-testid^="holding-row-"] .holdings-canonical-name.serif`.

### 契約 7 · P&L block — small `$` sym + main number tone-colored

**Source**: `HOLDINGS-PAGE-SPEC.md §4.1.5`

```
[num 18px pos/neg]  +$48,200    ← 主數字（$ 做小）
[num 12px pos/neg]  +12.84%     ← 百分比 opacity 0.8
```

**Hard rule**:

- `$` sign smaller than the numeral (`.sym` className per spec)
- Both lines colored per pnl sign (positive → `var(--cta)`, negative → `var(--negative)`)
- Percentage line `opacity: 0.8`
- Right-aligned

### 契約 8 · 持倉頁頂部的類別分佈（owner D3 的搬遷終點）

**Source**：owner 決議 `docs/decisions/2026-08-29-redesign-owner-decisions.md` §D3「不是刪掉出處資訊……要決定它搬到哪裡」＋ DASHBOARD LOCK 契約 6（首頁小字不再說組成）。驗收條件是**使用者在實際可達的持倉頁看得到**，不是檔案裡有一支 helper。

**掛載位置**：`HoldingsPanel` 實際 render 的頂部摘要（`holdings-glance-header` 的文字區，緊接在 `holdings-glance-header-summary` 之後），新元素 `[data-testid="holdings-glance-type-breakdown"]`。`HoldingsSummary` 目前沒有掛在持倉頁上，改它不算搬遷。

**Hard rule**：

- **計數集合**：與 DASHBOARD 契約 6 共用同一個**已確認的有效持倉集合**（`qty` 是有限數且 > 0；`qty = 0` 的已清倉列不算；`qty` 非法不算有效持倉也不當清倉）；按持倉列（每個代碼一列）計數；範圍是**整個組合**，不受列表的搜尋／篩選影響（若日後要做「目前篩選」版，另定並標明）。沒有收盤價的持倉照樣算進分佈。
- **分類**：用 canonical `getInstrumentTypeLabel` 的回傳字串（trim 後；空字串歸「未分類」），**不自行改名、不合併別名**（resolver 回「股票」就印「股票」，不改成「個股」；`ETF` 與 `etf` 是不同字串就分開——要合併先定正式映射與測試）。
- **格式**：`{分類} {數量}`，以 `·` 連接；依數量由多到少，同數量依分類字串的 **Unicode 碼位順序**（不用 `localeCompare`，避免隨 runtime locale 漂）。例：`股票 16 · ETF 3 · 權證 1`。
- **單一類別也印**（`ETF 2`、`權證 2`、`未分類 2`）——檔數說不出是哪一類。只有讀取中、讀取失敗或已確認零有效持倉時不印。
- 小字樣式：11px、`C.textMute`（ESLint typography 例外須帶 `-- ticket=D3 reason=…`）。

**時序**：這一格必須跟 DASHBOARD 契約 6 **同一支 UI PR** 落地——首頁拿掉組成的那一刻，持倉頁就要已經看得到。

**Selector 與 witness**：從持倉頁的真入口進入（「我」＝owner、示範乙＝insider-compressed 各一次），斷言 `holdings-glance-type-breakdown` **可見**（不是只在隱藏 DOM），文字逐字符合：多類別（含同數量排序）、單一類別、含「未分類」、含 `qty = 0` 列（不計入）、含缺價持倉（計入）、已確認零持倉（不存在）。只斷言 helper 或原始碼用了 canonical resolver 不算搬遷驗收。

---

### 契約 14 · 頁首摘要的涵蓋檔數與標題句（2026-12-23）

**涵蓋檔數**：「累積」與「本日」兩個口徑的合計都用四頁共用的 `src/lib/dayValuation.js`（規則見 NAV／HEADER 契約 4「當天報價的共用算法」）。`[data-testid="holdings-glance-coverage"]` 逐字「17/20 檔有報價 · 截至 12/22 · 3 檔沒有當天報價，沒算在裡面」；當報價來自盤中即時價時（`isIntraday` 為真），「截至 M/D」後方比照首頁與總覽加上「 盤中」（例：「4/4 檔有報價 · 截至 12/29 盤中」；2026-12-24 補，原文「『17/20 檔有報價 · 截至 12/22 · 3 檔沒有當天報價，沒算在裡面』」）；有排除時 `[data-testid="holdings-glance-left-out"]` 列出是哪幾檔（「沒有當天報價：名稱、名稱」）。insider-compressed 組合不列名稱。

**標題句**：`holdings-glance-headline` 是「{累積／本日}{順風／逆風／持平}，{N} 檔從買進跌 12% 以上。」，N 是停損規則（`STOP_LOSS_RULE_LABEL`＝「從買進跌 12% 以上」，2026-12-24 補 H-5）只數有當天報價持股實際算出的檔數；0 檔時寫「沒有一檔從買進跌 12% 以上。」（若有未判持股，寫「有報價的 M 檔沒有從買進跌 12% 以上」並列出「另有 N 檔用舊價，沒判」／「N 檔沒有價格，沒判」）。「本日」只給當天的報價；數字來自較早的交易日時改印日期，例：「12/24 順風」「12/24 損益」。不得寫死檔數，也不得寫「該收手」這類叫人買賣的句子。

**舊價日期與停損牌子（2026-12-24 補）**：清單、報紙、光譜與抽屜「現價／市值」顯示舊價時，有日期一律附「（截至 M/D）」，沒有日期一律附「（日期不明）」（抽屜副標由 `資料日期待補` 改為 `日期不明`）。光譜與報紙的「停損」牌子與大標共用 `collectDangerHoldings`，觸發幾檔就掛幾檔（insider-compressed 組合仍不列任何單檔明細）。持倉頁遇到 `isSeedFallbackHoldings` 時不得列出任何預設持股或停損檔數，顯示「讀不到持倉，按重試」與重試鈕（接重新載入），待真實持倉讀回後自動恢復。

**停損「全部不判」條件（2026-12-24 補 · review2 major 1）**：只有「今天是交易日（`isTradingDay`）、台北時間已達 `POST_CLOSE_SYNC_MINUTES`（13:35）、且當天收盤價一檔都沒拿到」才全部不判停損（`stopLossQuotesStale`）。13:35 以前、週末與休市日照上一個收盤日判；頁首「停在前一交易日」仍由獨立的 `quoteDayIsFallback` 控制，兩者不共用。持倉大標、光譜、報紙、清單、看板五處共用同一個 `stopLossQuotesStale`；單檔舊價規則不變。

**只看合計模式的停損摘要（2026-12-24 補 · review2 minor 1／H-5）**：`!isViewModeEnabled('showHoldingsRows', viewMode)`（`insider-compressed`）時，持倉頁大標副標只寫 `1 檔從買進跌 12% 以上`／`N 檔從買進跌 12% 以上`，不得在文字或任何 DOM 屬性（`title`、`aria-label`、`data-code` 等）印出持股名稱或代號。

**收盤價同步失敗狀態（2026-12-24 補 · H-17）**：`同步收盤價` 按鈕旁在 `marketPriceSync?.status === 'failed'` 時，改顯示收盤價失敗時間與目前沿用的價格日期（`M/D HH:MM 收盤價同步失敗，現在是 M/D 的價`；無時間或無價格日期時省略該段），不得繼續顯示與收盤價無關的追蹤清單 `已同步` 徽章。

**清單篩選不改頁首總計（2026-12-24 補 · H-2；2027-01-02 補 PD-107 集中度涵蓋提示）**：`未實現累積`／`本日損益` 與 `holdings-glance-coverage` 永遠計算整個組合（`sourceHoldings`；`insider-compressed` 模式為 `tableHoldings`），清單檢視套用篩選只縮小下方表格列，不得讓頁首總計在標題未變的情況下變成篩選子集。當 `buildHoldingsFilterModel` 算出的 `concentrationCoverage.excludedCount > 0`（有持股因股數讀不到、缺收盤價或缺市值無法算入集中度）時，持倉篩選列（`HoldingsFilterChipBar`，由 `HoldingsPanelChunk` 傳入 `concentrationCoverage.note`）於 `[data-testid="holdings-concentration-coverage-note"]` 印出「集中度少算 N 檔（…）」小字（只印檔數與原因，不列股票代號與名稱）；排除為 0 檔時不印，`insider-compressed` 維持隱藏篩選列。

**賺賠檔數單一算法（2026-12-24 補 · H-14）**：大標的賺賠檔數與篩選鈕「賺／賠」共用 `resolveHoldingGlanceMetric` 與 `hasDayQuote` 規則；累積口徑下無當天報價（或舊價）的持股兩邊都不計入賺賠。

**賺賠用字不用紅綠（2026-12-26 補 · H-10；2027-01-02 補 G3）**：頁首副標顯示 `N 賺 M 賠`（取代 `N 紅 M 綠`），與畫面實際橘／灰視覺一致；光譜在損益為 0 時顯示 `0.0% 打平`（H-11，已於 `6e3f9a6` 完成），有漲跌幅但今日損益讀不到時只顯示漲跌幅（如 `+2.5%`、`-1.8%`、`+0.0%`），不得誤印 `0.0% 打平` 或 `↑賺`/`↓賠`。

**本日／累積切換（2026-12-24 補 · H-6）**：光譜、報紙與清單三種檢視都保留 `[data-testid="holdings-glance-metric-toggle"]`（本日／累積切換），避免在清單檢視無法切回累積口徑。

**手機報紙檢視大數字防重疊（2026-12-24 補 · M-1）**：手機（`useIsMobile`）報紙檢視中，絕對值達 10,000 以上的市值與損益改顯示為 `萬`（例：`2,240.4萬`、`+245.4萬`），`aria-label` 保留精確損益與報酬率，欄位使用 `minmax(..., auto)` 與 `column-gap` 避免數字黏在一起；桌面維持精確數字。

**手機預設清單與光譜標註（2026-12-24 補 · M-3／F1 修正一／修正三／修正四）**：手機改用獨立存放鍵 `pf-{id}-holdings-view-mobile-v2`，不把舊版自動存進 `pf-{id}-holdings-view-v1` 的 `'spectrum'` 當成本人選擇；手機未保存新偏好時預設開啟「清單」（不靜默寫入 `localStorage`），之後本人選什麼就記什麼。使用者手動切到光譜時：手機上方顯示「點一根看名稱，再點一次打開」，點選哪一根才顯示該根名稱與漲跌幅（避免字疊住），再點同一根開詳情，未點時每根 `aria-label` 仍保留名稱與漲跌，且「↑ 賺」「↓ 賠」圖例貼齊左側。桌機維持 `pf-{id}-holdings-view-v1`、預設光譜，冠軍／停損與 hover／焦點顯示標註。

**法人動向日期（2026-12-24 補 · P-7；2027-01-01 補不齊規則）**：抽屜「法人動向 · 5 日」五個交易日齊全時，維持 `三大法人 5 日累計 {+/-N} 張`，並在 `institutionalFlow.lastUpdated`（或 `series` 最後一筆日期）已知時，緊接顯示 `（截至 M/D）`（`[data-testid="holding-drawer-flow-as-of"]`），與原先一字不差。近 5 個交易日缺一天、缺一項（且無官方 `total`）、同日重複列或上游 `total5d` 為 `null`／未提供時：柱子只畫窗口內有有效資料的那幾天，`FlowBars` 不可自行加總柱子代替五日合計；合計行改顯示 `近 5 個交易日只有 {N} 天資料，不算累計`（若傳入 5 根柱子仍無 `total5d`，顯示 `近 5 個交易日資料不齊，不算累計`），後方照舊接 `（截至 M/D）`。窗口內一天有效資料都沒有時維持現有空白句（`EMPTY_FLOW_COPY`）。

**抽屜產業新聞排序、日期與連結（2026-12-24 補 · P-16）**：抽屜「產業新聞」改為新到舊排序（`dayDelta` 降冪，同日再依 `date`、`time` 降冪）；日期欄顯示 `今天`／`昨日`／`明天` 或實際日曆 `M/D`（僅無有效 `date` 時退回 `+Nd`／`-Nd`）；標題具備安全連結（經 `sanitizeHref` 驗證）時渲染 `<a target="_blank" rel="noopener noreferrer">` 供點擊開原文。

**抽屜近期收盤提及、短窗高低點、估值中位與 PER 帶（2026-12-24 補 · P-6／P-11／P-20／P-21）**：

- **P-6**：抽屜標題由「近 7 日收盤提及」改為「最近幾次收盤提及」（空態文案同步為「最近幾次收盤分析還沒提到這檔。等資料補齊就會把這檔放進觀察。」），反映資料實際只取最近三份收盤分析。
- **P-11**：`PricePositionBar` 接收 `rangeSampleCount`；有效交易日數 `< 200` 時，兩端標籤與 `aria-label` 由「52W 低／52W 高」改印「近 N 天最低／近 N 天最高」（收盤區間模式為「近 N 天收盤低／近 N 天收盤高」，標題改印「近 N 天收盤區間」）；滿 200 個交易日或樣本數未知時維持「52W 低／52W 高」。
- **P-20**：`ValuationNumberLine` 底部摘要依實際條數動態顯示「兩法中位」／「三法中位」（一般情況為 `{N} 法中位`），不得在 2 條時印「三法中位」。
- **P-21**：抽屜在缺少預計算 `historicalPerBand` 且具 `valuationHistory` 時，按需載入該檔 `financials` 並以共用 `computeEpsTTM`／`computeHistoricalPerBand` 補齊本益比估值帶；`TargetReferenceRows` 過濾系統推導的「歷史PE低標／均值／高標」（含 `per-band`／`historical-per-band`／`finmind-per-band` 標記），避免將系統估值當成來源不明的券商報告列出。

**列上的標籤與展開列第三欄**：標籤只由停損規則（停損／驗證）或報酬率門檻（順風）決定；「本週主力」退役，因為它只看累積報酬率與排在第一列，沒有任何本週或主力的資料。第三欄印使用者自己寫的買進理由，kicker 是「買進理由」，不掛「AI 觀察 · 收盤分析提取」；沒寫時印「{名稱} 還沒寫買進理由。從買進到現在 {報酬率}。」，沒有當天報價時後半句改成「沒有當天報價，損益先不算。」。

**抽屜買進理由與表單統一用詞（2026-12-24 補 · T-2／T-3）**：抽屜「買進理由」區塊同時顯示已儲存的「買進理由」、「預期」、「破壞條件」三欄（有填才印）；按鈕統一為「編輯買進理由 →」。表單與標題統一稱為「買進理由」（不再混用「投資理由／買進論述」）。已有買進理由時開啟編輯表單，副標不得顯示「還沒整理投資理由」，改顯示「修改 {名稱} 的買進理由、預期與破壞條件。」。

**Test**：`tests/components/holdingsPanel.test.jsx`、`tests/components/HoldingsTable.test.jsx`、`tests/components/holdingsAggregateOnlyPanel.test.jsx`、`tests/hooks/dayValuationFourPlaces.test.jsx`。

---

### 契約 9 · 券商報告日期與來源資格（#1170）

**Authority**：本人 2026-10-10(Sat) 裁決：「有日期＋附報告來源才進券商共識與距離%；留空照存、可見、不算入。」及「存起來，標『報告日期不明』」。本契約同時適用持倉清單、`HoldingDetailPane` 與 `HoldingDrillPane`，不得只修一個 pane。

**生效範圍**：本 LOCK 先行；以下為後續 containment／writer PR 的目標契約，LOCK 合併本身不代表現行 UI 已符合。

**共用資格（以下各頁引用本段，不自創 fallback）**：

1. 每個實際貢獻來源都須核對股票、可辨識券商、目標值、完整有效報告發布日與同份原始報告來源的綁定；手動表單的完整日期＋可定位原始報告連結或文件，與本人填的股票／券商／目標值一起由明確保存操作形成 `owner-attested`（本人登錄），依本人裁決可入共識；機器核對則另標 `source-verified`；stored source-verified／verified 字面本身沒有資格，讀取當下必須從 authority record 重新核對綁定，registry 上線之前個別報告不承認 source-verified（統計值另按第3點）。僅日期、僅 URL、AI 自述或自動 writer 塞入 owner-attested 字面均不合格。手動不要求未授權的 live fetch 或新增機器服務；畫面明標「本人登錄」，不稱機器已驗真。日期為報告曆日，不用新聞日、研究日、採集日、登錄日、`updatedAt` 或今天補空值。未來日／非法日不合格；as-of 缺失不算距離。
2. 拒寫目標值不等於遺忘衝突；衝突證據／隔離紀錄須跨 refresh、序列化、hydrate 與重新載入保留，直到原始來源證明取代關係。既有目標值照留，但被隔離券商不貢獻；不得因拒寫新值或 reload 恢復其貢獻。每家券商只取一份最新合格報告；同券商同日異值且沒有可驗取代證據為待釐清，該券商不貢獻，不按採集順序選勝者。匿名外資、媒體名、OCR、手動、本次深度研究、歷史 PE 區間不能當可辨識券商。
3. 個別 broker report 與統計值分型。統計資料使用可核對的統計截至日、統計來源與實際樣本口徑；不得稱截至日為各券商報告發布日，也不得把統計樣本數與逐份報告列數混成券商家數。
4. 距離使用同一選中 target 的資格與來源 metadata，以及有截至日的同一現價基準。不得選未知 target 卻借別份合格共識的日期或距離；不得把新聞原文的上檔百分比混入計算。沿用既有各用途 freshness 門檻；未知、衝突、過期皆不顯示可操作距離。只有合格貢獻值能形成可操作共識；未知觀測不加入任何「參考均值」。
5. 舊三欄 broker 資料在讀取時投影為未知。缺 origin 的 scalar 標「登錄目標（來源未確認）」而不是「報告日期不明」，原數字照留、不回補不刪，不冒稱本人設定或券商共識，也不顯示可操作距離。既有「手動目標價」受控欄沒有保存按鈕，PR1 以使用者 onChange 造成的實際有效值變更建立 owner origin（同值不觸發）；來源未確認時於個人目標參考列與手動目標價欄旁提供「這是我設的」一鍵確認按鈕（觸發 `onUpdateTarget(code, value, { confirmOrigin: true })` 建立 owner origin，不必先改別的數字再改回），亦可直接修改數值；不以與 broker 值相同或不同來猜來源。（2026-12-24 補 · P-18；原句「來源未確認標籤旁逐字提示『在手動目標價欄修改數值即設為個人目標；要保留原數字，可先調整再改回。』；不新增確認按鈕、不用與 broker 值相同或不同來猜來源。」）由上述本人欄位值變更或確認按鈕建立 owner origin 的個人目標、及依固定 main 現行唯一論述表單 targetPrice 寫入點推定的 thesis 目標（不要求舊 thesis 逐筆 origin；static gate 限制此寫入入口，main 以前的來源歷史未稽核，風險另列），保留其個人距離語意、明標「個人目標／論述目標」，不加入券商共識；OCR 券商值不得寫成個人目標。
6. 可信新聞日只有在來源證明該報告當時已存在時才可作發布上界，不能作發布日。新聞較晚或數字不同不足以判定既有報告被取代；原始來源明言修訂且次序可核對時，該券商貢獻暫列待釐清。不拿不可驗 legacy date 宣稱已證過期。

**狀態模型**：日期解析／精度、來源證據資格、數值衝突是三個獨立軸；日期已證與數值衝突可以同時成立。`data-date-status`／呈現摘要 enum 不得取代 underlying evidence；legacy projection 不改原始證據。

**目標存在性與刷新**：`targetPresence`＝`none|reference-only|eligible-source`，與解析／證據／衝突及 freshness 分開；存在有限正值觀測但沒有合格來源是 reference-only，不是 missing。reference-only 的 `freshness.targets`＝`unverified`，UI 用「報告日期不明，已留作參考」（unclassified scalar 用來源未確認），不當 fresh 或 stale，不設目標新資料注意訊號、不加入「尚未取得／待補齊」計數、不提高目標刷新優先權；目標刷新分數明定 unverified＝0（和 fresh 相同）；獨立其他缺口仍照原排程計分，未新增timer或重試週期。曾僅憑legacy fallback日期被算stale的股票會失去那項目標刷新分、不再因該項加入佇列，不能聲稱該股票目標cadence完全保留；若全部分數為0，沿用原filter不入佇列。none 才表示尚無目標觀測。eligible-source 只由合格貢獻日算等級，禁止採集時間字串當等級。抓取失敗另列 fetch error，不把保留觀測當沒有資料；其他 alert／虧損／事件／缺基本面仍依原規則計數。過期合格來源保留其 stale 狀態。

**合格集合成分揭露**：逐筆 owner-attested 標「本人登錄」；共識的實際貢獻 firm 中若有 owner-attested，旁標「含本人登錄 N 家」（N 是實際貢獻的 distinct firm 數，不是row數；同firm有source-verified同份證據則按已驗來源分型，不重算兩家）。此揭露同樣傳至兩pane／清單、日報KPI與摘要／print、首頁目標判斷、日報／研究／Podcast prompt；prompt帶逐貢獻 `evidenceKind` 及ownerAttestedFirmCount，不能把本人聲明無聲混成機器驗真。

**顯示**：

- 未知報告逐筆顯示原目標數字與出處，逐筆標「報告日期不明」；有原始 date 但無證據時只標「原登錄日期（未核對）」，不得冒充報告發布日。沒來源顯示「來源未提供」，不得捏造連結。合格日期列用完整西元年＋星期。
- 未知／待釐清／過期值保留參考列；同一列及其圖表、price-position bar、tooltip 不顯示距離百分比或以該值形成「到價／接近目標／估值上緣」的判斷。未知列不畫成新鮮綠標；給 `PricePositionBar`／`ValuationNumberLine` 的該目標值必須是 null，不畫 marker（原始數字另在參考列可見）。合格集合為空時顯示「目前無可核對的券商共識」，不得用未知均值填位。
- 同日異值顯示「同日報告數值衝突，待釐清」；實際 transaction 回報 conflict／invalid 時不得顯示目標儲存成功。新聞保存與目標保存結果分列。
- **（2026-10-14 補，契約 11）** 依 STANDARD-v1，券商目標只當附註：`ValuationNumberLine` 一律不畫券商 marker，**合格目標也不畫**；合格目標照本契約的資格、距離與揭露規則，只出現在參考列。本段其他規則不變。
- **（2026-12-24 補；2026-12-26 候選修訂，待獨立簽）** 合格統計的顯示：「機構統計平均 {數字} 元 · 統計截至 {完整西元年＋星期}，N 家」；只有中位數時寫「機構統計中位數」。任何家數都不稱共識、單一來源、券商均目標。持倉頁、詳情與報告全部統一為 90 天（剛好第 90 天不算舊，第 91 天才算）：超過 90 天加「已過 90 天，只供參考」，不算距離，且有目標價的地方一定印完整西元年月日（個人自己填的目標價無日期，不標舊、不印日期）。統計不產生到價、上緣、需復盤的判斷。「目前無可核對的券商共識」只在沒有合格報告、也沒有合格統計時顯示。來源寫「鉅亨網」。持倉頁上方的「偏舊」標籤不看統計。

**Selector／oracle**：沿用 `holding-detail-pane-desktop`／`holding-detail-pane-mobile`、`holding-drill-{code}`；後續 PR 新增 `holding-target-reference-row`（每筆 `data-date-status`）、`holding-target-source`、`holding-target-date-status`、`holding-target-distance`、`holding-target-consensus`，兩個 pane 用相同子 selector。未知 fixture 的 reference row 及 source 可見、date-status 為 unknown、distance count 為 0；混合 fixture 只由合格不同券商計均值，未知列仍在。以 drawer、drill、清單真入口各驗；owner 與示範乙、375px 與桌面皆驗。測試不得 mock 共用 qualification。

---

### 契約 10 · 持倉詳情的產業新聞空狀態（#1128）

**Authority**：issue #1128 的工程需求；依 `CLAUDE.md` 鐵律 14，由 Codex＋Claude 雙方明文簽字後採納，LOCK PR 引用雙方原文，不冒稱本人裁決。句子單一 authority 為 `src/lib/newsEmptyReasonCopy.js`。

**生效範圍**：本 LOCK 先獨立合併；以下為後續 UI／runtime 工程 PR 的目標契約，LOCK 合併不代表 #1128 已修好。現行契約 1–9 不變。

#### 工程約束（不屬 fidelity 測項）

1. composer 或其共用 hook/store 持有 news-feed request/cache，情報與持倉詳情共用 request identity 的結果；identity 至少按 canonical 持倉代碼集合及既有品質模式隔離、pending 去重。抽屜顯示的原因句，必須與卡片判空所依據的新聞 items 出自同一份 news-feed 回應（同一 request identity 的同一次 resolved payload）；相同 key 但不同次回應不算同源。只有下方「歷史事件的 coverage 適用界線」明訂的窗外歷史例外得不構成阻擋，其餘做不到同源一律 state-only，不得用另一次請求的 coverage 解釋這次的空，也不得以 item 端 `sourceUpdatedAt` 或相同時間戳推定同源。成功刷新時 items 與 coverage 同批更新；股票／組合／品質模式切換、失敗與非同步亂序不得讓舊 request 文案落到新標的。
2. coverage 僅在 runtime／authority 邊界使用。composer 用 `newsEmptyCopyByCodeFromCoverage(payload, [code])` 或對完整持倉集合的一次等價投影取得句子（抽屜與情報頁可各有一份投影，但同取此 snapshot，抽屜例外不得擴及情報頁），經既有 context／持倉入口，傳至 `HoldingDetailPane` 的獨立 `emptyCopy` prop，再傳 `IndustryNewsCard`。component 不命名或解讀 raw news reason；`buildHoldingDetailDossier()` 不添加沒有 producer 的假 reason 欄位。
3. 不把 `buildNewsFeedResultPayload()`／錯誤 payload 的 `items` 直接送進卡片，尤其不得送入 preview 示範新聞；卡片 items 來源維持真新聞的 `newsEvents` → `buildIndustryNewsItemsFromNewsEvents`。composer（或其共用 hook/store）只把該次回應中可識別為真新聞、未混入 preview 的資料投影為 `newsEvents`，並保留同次 resolved payload 的 provenance。`metadata.usingPreview` 不得作為加入示範新聞或清除同源 coverage 的依據；無法區分真新聞與 preview 時，不得將包裝後 `items` 投影為真新聞 events。該次真新聞 items 為空但 coverage 有效時，仍可使用同批 coverage 的原因句。
4. resolved 沿用既有 TTL：品質模式 `off` 為 60 秒、非 `off` 為 0、錯誤結果 15 秒。TTL 僅決定新需求邊界能否重用 resolved cache，不是 render／effect 自動重抓的觸發器，也不使 active view 已採用的同批 items／coverage snapshot 自動失效。active snapshot 可持續顯示同源原因句，但不宣稱資料仍 fresh；新需求邊界僅有已過期 cache、尚未取得可採用的同源成功 payload 時使用 state-only。失敗、identity 改變或參與判空的來源不再同批時，原因句退回 state-only；窗外歷史例外僅依下方適用界線。抽屜**額外發起**請求只在本檔卡片 items 為 0，或本 session 尚未採用 snapshot 且本檔目前快取的新聞全為過去日期（`!items.some((item) => item.dayDelta >= 0)`）時，且需求進入或 identity 改變（開啟／重開抽屜、切換股票／組合／品質模式）時評估 cache；當卡片僅顯示過去日期的新聞時，標題列附加 ` · 新聞更新到 M/D`。每次需求邊界最多發起 1 次，pending 或仍有效的 resolved 命中新增 0 次。同一抽屜單純 rerender、TTL 自動到期均新增 0 次，不加輪詢或新刷新 UI。情報頁及既有新聞更新仍可經共用入口發起請求，不受「空抽屜開啟」限制；同 identity 的 concurrent consumers 只允許 1 次實際 fetch。工程 PR 用 fake clock、控制 promise 與請求計數驗證：固定 identity 下開／重開 N 次最多增加 N 次抽屜需求 fetch，rerender M 次增加 0 次，TTL 0 亦然；有效 cache／pending 命中可更少。全域有別檔新聞但本檔 items 為 0 仍處理本檔 coverage，不能照搬 NewsPanel 的全域 `newsEvents.length === 0` 條件。

#### 顯示與逐字 oracle

**空態判定**：

| 卡片實際 items | `emptyCopy` 輸入                                                          | 呈現                                                                                   |
| -------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 長度 0         | trim 後非空字串                                                           | `data-state="empty"`；顯示 trim 後句子，取代 state-only 句                             |
| 長度 0         | null／undefined／空字串／純空白／非字串（含數字、true、陣列、物件、Date） | `data-state="empty"`；顯示 state-only 句，不作字串 coerce                              |
| 長度 > 0       | 任意值                                                                    | `data-state="ready"`；保留原新聞列／標題／展開動作；`emptyCopy` 不得出現在卡片任何位置 |

state-only 空態逐字為「這一版沒有 {displayName} 的產業新聞。」；`displayName` 沿用抽屜現行顯示名，名稱缺值沿用「本檔」。無 coverage、無對應 row、無 reason、尚未取得、請求失敗、不同源或新需求邊界僅有已過期 cache 均不得猜原因。抽屜不得使用 `resolveNewsCoverageBadgeLabel` 的任何標籤、情報頁 fallback「目前沒有持倉相關新聞。」或自寫原因／狀態句。

known reason、未知非空 reason 與矛盾 coverage 都沿用 authority 的逐字句子，不能把上限截斷或未知蒐集狀態說成沒有新聞。原因句識別名稱以 canonical code 投影，state-only 使用 displayName，這個差異刻意保留；不另寫 reason→stockName 文案表。品質過濾提示「（本週已過濾 N 則來源品質較低的內容。）」照現行條件附在兩種空態句下方。

canonical exact row 指 `coverage.byStock` 的 raw key 與此次投影的 canonical code 逐字相等；不是正規化後才相等。有 exact row 時依 authority 優先使用該 row，不因其他非 exact row 的 reason 不一致而判矛盾；沒有 exact row 時才判非 exact rows 的衝突，結果不得依排列順序改變。

以下是獨立逐字 oracle；測試直接寫 literal expected，不 import authority 或由被測函式／本文解析器產生 expected：

| 情境                                                                                          | 逐字（抽屜顯示）                                                           |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 2330 `cap-truncated`                                                                          | 系統有抓到 2330 的新聞，但這次整體筆數超過蒐集上限，被截掉後一則都沒留下。 |
| 2330 未知非空 reason                                                                          | 新聞蒐集狀態未知，暫時無法確認 2330 是否有相關新聞。                       |
| 2330 兩個非 exact raw row reason 不一致，且無 canonical exact row                             | 2330 的新聞蒐集結果不一致，暫時無法判定是否沒有新聞。                      |
| 0050 `instrument-excluded`                                                                    | 0050 是 ETF / 權證 / 指數，目前不在新聞蒐集名單。                          |
| 2330（顯示名 台積電）無 coverage／無 row／無 reason／失敗／不同源／新需求邊界僅有已過期 cache | 這一版沒有 台積電 的產業新聞。                                             |
| 2330 `window-filtered-out`                                                                    | 系統找到 2330 的內容，但都超出目前的時間範圍。試試拉長時間範圍看看。       |

`window-filtered-out` 逐字沿用；抽屜不新增時間範圍控制。句中建議在抽屜無對應操作、卡片既有缺 as-of 標示是已知殘留，留待另案改善；本契約不改 authority 文案、不新增日期 UI，也不借用交易日語意替新聞時間窗補日期。

#### Selector 與後續工程 witness

**Selector**：在實際可達且可見的 `[data-testid="holding-detail-pane-mobile"]`／`[data-testid="holding-detail-pane-desktop"]` 內，驗 `[data-testid="industry-news-card"][data-state="empty"]` 的逐字句；有新聞驗 `data-state="ready"` 及原新聞標題。pane 內 selector 要求適用真入口 wiring／目視；直接 render 卡片的 fidelity 不宣稱抽屜可達性。

- **Fidelity**：`tests/design-fidelity/holdings.test.jsx` 新增 `describe('Holdings · 契約 10 …')`，直接 render `IndustryNewsCard`（或 `HoldingDetailPane`）並給 `emptyCopy`，逐項斷言上面判定表、逐字 oracle、品質過濾提示與 `data-state`；只有既有契約 1–6 綠不算驗到契約 10。
- **Wiring witness**（放 `tests/hooks/` 或 `tests/components/`）：從 news-feed fetch stub 經 composer／既有 context 進持倉真入口、打開抽屜，斷言逐字句，不手造 dossier reason 或直接注入卡片的 expected prop。涵蓋同 key 的異次 payload A／B（A 為參與判空的卡片來源、B 有 `cap-truncated`；須 state-only；窗外歷史例外另依下方適用界線）、同源 payload、空 raw items＋preview 包裝（不得出現獨立寫死的 preview 標題）、全域有新聞但本檔被截、known／unknown／矛盾／excluded／缺值、有新聞、TTL／品質模式／pending 去重、cache 命中、失敗、切換股票／組合、late response 與卸載。矛盾 raw row fixture 另驗 canonical exact row 優先與順序獨立，不把所有 duplicate 都當矛盾。
- **目視**：375×812、1280×900 Chromium 從持倉真入口開抽屜，空句可見、正常換行、不溢出；留 screenshot 路徑及目視紀錄，fixture 不冒稱真行情。
- **Mutation**：拿掉卡片對 `emptyCopy` 的使用，由 fidelity 的逐字斷言變紅；拿掉 composer→抽屜的 `emptyCopy` 傳遞、把同源檢查改成永遠真，各由 wiring witness 的逐字斷言變紅。每個實際修法還原 exact pre-fix expression 得資料 assertion RED，再還原 GREEN；TypeError／timeout 不算。目視另附真入口證據，不把三種 mutation 說成三個目視測項。

#### 歷史事件的 coverage 適用界線（#1128）

以下為對工程約束 1／4 與異次 payload A／B witness 的窄幅補充，合併後才由獨立 code PR 落地。**本例外僅供持倉抽屜使用**；composer 必須區分抽屜與情報頁的句子投影，不得放寬供情報頁使用的 `emptyCopyByCode`。情報頁的 newsEvents／filteredEvents 兩條 stream 分支與原同源判定維持原樣，不在本次追加產品行為。原新聞時間窗、句子 authority、TTL 與刷新入口沿用。

- 對同 code 的異源 news-feed 歷史事件，先用 `selectNewsFeedEventSource` 選出的 source，沿用卡片相同 code／顯示名與既有單筆品質規則（不另外傳品質模式）、以本次抽屜句子投影計算時取得的單一 `now`（同一投影內所有判斷共用，台北日曆換算與卡片相同），經原 `buildIndustryNewsItemsFromNewsEvents` 確認：不限時間窗時能產生一列合法新聞，且台北日曆 `dayDelta < -8`，且滿足下述 code PR 的 selector 無影響證明義務。只有全部條件可證時，這筆才不阻擋**抽屜**的本輪 coverage 原因句。`dayDelta === -8` 仍在窗內；未來側即使 `dayDelta > 8` 也不適用。不要求投影與卡片 memo 在同一時點；時點不同仍由判定表「長度 > 0 時 `emptyCopy` 不得出現」及投影時 `dayDelta >= -8` 的異源事件一律阻擋保護，測試用 fake clock 控制兩個時點。只說「目前 selector 回空」不足以證明；不能把日期無法解析、品質過濾、缺值或未知事件混作窗外歷史。
- 這是「不參與抽屜當輪判空」的例外，不是補授 provenance。同一 session 的較早 payload 與舊 session 適用同樣的證明條件；保留全部歷史事件、原 provenance 與 owner lifecycle 欄位。不得刪事件、改 sessionId、用相同 request key／時間戳推同源、改用 snapshot 替換 newsEvents 來取得句子。外層 owner 的日期不能代替選出的 source 日期。其餘仍參與判空的 news-feed items 必須來自同一次 resolved payload。
- 未確認來源指 `selectNewsFeedEventSource` 回 `null`（含 owner／nested source 不一致），仍維持 state-only；沒有 `newsFeedProvenance` 的舊紀錄，只要選出的 source 通過上述合法性與 `dayDelta < -8`，同樣適用本例外。無效或缺失日期、窗內與未來異源事件、不能滿足下述 selector 證明義務時，維持 state-only；任何一筆 nested source 不合法仍維持**全股票** state-only，不因這次例外縮成逐檔檢查。不替 unknown 宣稱「沒有新聞」。既有 exact row／unknown reason／矛盾 coverage 的 authority 優先序維持原樣。
- 「完整 selector 流程無影響」是 code PR 的證明義務，不是 runtime 額外判斷：PR 引用原 selector 單筆篩選先於 dedupe、dedupe key 含日期、視窗檢查前無跨筆截斷的 file:line，並以「同標題 -9 與窗內各一筆、正反兩種順序 → 卡片 items 與抽屜句子皆相同」witness 釘住。runtime 只對相關且不在本輪 snapshot 的 source 逐筆判定，不對全陣列反覆重跑 selector。日後若在視窗前加入跨筆步驟，改動者須使本例外回到 state-only 並先修 LOCK；不宣稱現有 runtime 能自動偵測未來 selector 改動。
- 原因句仍只轉述本輪成功 payload 的 coverage，不能據此推定歷史上沒有新聞、collector 的查詢窗、資料仍 fresh，或拿另一回應的 coverage 解釋窗內事件。本例外不新增日期 UI，不改原逐字句子。
- 原 A/B witness 的 A 改成「窗內但自帶 enforce／hard 而不顯示」時，B 即使有截斷原因也須 state-only；保留只靠抽屜顯示名命中的異源拒絕 witness，不能把兩支既有拒絕測試只改 expected 就算完成。另加「A 早於 -8 日且通過上述合法性條件＋本輪 B 全域截斷 → 抽屜顯示原 cap 逐字句」，還原 exact pre-fix expression 必須讓此資料 assertion 變 RED，再復原 GREEN。
- code PR 的真 request→composer→context→drawer fixture 必須覆蓋：同 code 混舊 session／同 session 舊 payload／本輪事件、-9 與 -8 邊界、未來 +9、同名與 title-only、owner/source 日期不同、畸形 nested source、順序與重複事件；無 provenance 的合法舊紀錄 -41＋本輪 cap → 抽屜顯示 cap 原句；本輪全域截斷、真零結果、未知／矛盾／缺 row、error／pending／TTL／品質模式／切組合與 late response。抽屜 ready 時不得出現原因句；跨台北午夜仍須守住此條且不新增時間依賴重算、timer、輪詢或 fetch。情報頁 `filteredEvents` 非空且不含 2330、A 為 -41 日合法異源、B 為 cap 時，仍顯示原 fallback；此 assertion 必須能區分兩份投影。newsEvents 分支也保留不被此例外改變的 regression witness，但不算該不變式的 tooth。375×812 與 1280×900 真入口檢視，fixture 不冒稱真行情。
- 除還原修法的 RED→GREEN，至少驗證：錯放未來側、同源檢查永遠真、略過 source／顯示名、略過全域畸形 source 阻擋、把情報頁 `emptyCopyByCode` 接成抽屜投影，各由資料斷言變 RED；TypeError／timeout 不算 mutation 證據。既有 pending／cache／rerender／TTL 的請求計數保護繼續生效。

工程 PR 的程序 gate 依 `CLAUDE.md` 鐵律 4／6／11／16；既有 `check:news-empty-reason-copy` 必須維持綠。本 LOCK PR 不實作以上測試或 UI，不以本輪既有測試綠宣稱契約 10 的 runtime 已驗收。

---

### 契約 11 · 估值數線＝STANDARD-v1 主尺三站（2026-10-14）

**Authority**：本人 2026-10-14 拍板「估值三把尺標準 v1」並要求套用到持倉看板（STD：`/home/chenkuichen/app/jcv-courses/docs/specs/valuation-rulers/STANDARD-v1.md`，含 owner 附錄）。工程細節依 `docs/decisions/2026-10-14-valuation-rulers-v1.md`（Codex＋Claude 依鐵律 14 明文簽字）。

**生效範圍**：本 LOCK 先行；目標契約由 PR-C 落地，LOCK 合併不代表現行數線已符合。契約 1–10 不變（契約 9 只補一行：數線不畫券商 marker）。

**資料來源**：數線只讀同一份 v1 result（決策 §2）。不得從舊的 PE／PB／殖利率帶、E2 per-band targets 或券商目標補位。

**顯示**：

1. **只畫一把主尺**：數線呈現主尺（PE／PB／PS 其中一把）的三個站牌：「上車站」（第 20%）、「下車安全帶」（第 50%）、「高壓站」（第 80%），以及現價。每站顯示價格與倍數，格式「上車站 {價格}（{倍數} 倍 {主尺}）」。高壓站旁的說明逐字為「高壓站是警報器，不是目標價」。
2. **主尺標示**：數線上方逐字「主尺：本益比 PE」／「主尺：股價淨值比 PB」／「主尺：股價營收比 PS」，下方寫每股基本面與期別，格式「近四季 EPS {值} 元（{起季}–{迄季}）」／「每股淨值 {值} 元（{財報季}）」／「近 12 月每股營收 {值} 元（{起月}–{迄月}）」。PB 用反推值時加註「每股淨值由當日股價淨值比反推，PBR 只有兩位小數，可能有小幅誤差」。
3. **截至日**：用共用 `<AsOfLabel>` 顯示 `resolvedAsOf`（盤後鐵約 R3），不自己 `new Date()`。
4. **參考點**：每個參考點只看**它自己的分項 status**決定畫不畫，各自標自己的日期與來源（STD §5 第 2 條），不借全域截至日。
   - 同業：`peer.status` 合格才畫點，標「同業參考（N 家平均）」。不合格時不畫點，在數線下方依 `peer.reason` 逐字顯示（不能在 N 未知時編一個 N）：

     | `peer.reason`                           | 逐字                                           |
     | --------------------------------------- | ---------------------------------------------- |
     | `missing-registry`                      | 同業參考：名單未建立                           |
     | `insufficient-peers`（有效家數已知）    | 同業參考：資料不足（有效同業 N 家，少於 3 家） |
     | `peer-data-unavailable`（有效家數未知） | 同業參考：同業資料尚未取得                     |
     | `source-conflict`                       | 同業參考：資料來源互相矛盾，待核對             |
     | `market-conflict`                       | 同業參考：同一代號出現在不同市場，待核對       |
     | `source-anomaly`                        | 同業參考：同業資料異常，待核對                 |
     | `selection-unavailable`                 | 同業參考：主尺尚未判定                         |
     | `fundamental-unavailable`               | 同業參考：本檔每股基本面無法取得               |
     | `nonfinite-result`                      | 同業參考：計算結果無效                         |

     `instrument-not-applicable`（ETF／權證／基金）不顯示同業段。公司身分只看正規化代號（決策 §6）。

   - 前瞻：`forward.status` 為 `not-modeled` 時不畫、不顯示文字。**有模型不等於合格**：只有 `forward.status` 合格才畫點，標「前瞻參考（{modelId} 預估）」；其餘 `forward.status` 為 `incomplete` 或 `conflict` 時不畫點，逐字顯示「前瞻參考：{原因}」（依 `result.forward.reason`：`forward-unqualified`→「預估資料未通過資格檢查」；`nonfinite-result`→「計算結果無效」；`snapshot-date-unavailable`→「評估日期未確認」；`no-model` 即 not-modeled，不顯示）。
   - 壓力測試：只有 `stress.status` 合格才畫點，標「壓力測試（預估 EPS 打八折）」；前瞻合格但壓力測試不合格時，逐字顯示下表的完整文字（表內已含「壓力測試：」，實作不得再加一次前綴）；前瞻不合格時不顯示壓力測試。

     前瞻合格（`forward.status = 'ok'`）時，壓力測試有三種結果：`stress.status = 'ok'` 且 `stress.reason = null` 時合格、畫點；其餘兩種不合格原因與逐字文案如下表。

     | `stress.reason`      | 完整顯示文字                             |
     | -------------------- | ---------------------------------------- |
     | `stress-unqualified` | 壓力測試：預估資料未通過壓力測試資格檢查 |
     | `nonfinite-result`   | 壓力測試：計算結果無效                   |

     `forward-unavailable`（前瞻不合格）、`no-model`、`instrument-not-applicable` 不顯示壓力測試段。Selector：`valuation-stress-ref`（合格才存在）、`valuation-stress-status`（帶 `data-reason`）。

5. **禁止**：不畫殖利率帶、不畫券商目標 marker、不顯示「三法中位」或任何跨尺中位／平均、不顯示「距中位」。
6. **單尺即畫**：主尺 stations 可用就畫數線，不要求 2 把以上的尺。
7. **資料不足**：stations 不可用時，不畫站牌數線，改顯示逐字「估值資料不足：{原因}」。**合格的同業／前瞻參考仍要看得到**（以獨立的參考文字呈現，各自帶日期與來源；版型不限），附註列也照常顯示，不因 stations 失敗而一起藏掉。下表十五個原因（與 PR-A 引擎 `valuationRulers.js` 的 stations／selection reason 逐一對應，代碼以引擎為準）只涵蓋 stations／selection 的不足，不是同業、前瞻或位置判斷的全部原因。原因逐字對照：

| reason（引擎代碼）             | 原因文字                                     |
| ------------------------------ | -------------------------------------------- |
| `listed-under-1y`              | 上市未滿一年                                 |
| `listing-date-unavailable`     | 上市日期未確認                               |
| `insufficient-valid-multiples` | 有效倍數未滿 240 個交易日                    |
| `history-unavailable`          | 歷史倍數資料尚未取得                         |
| `source-anomaly`               | 倍數資料異常，待核對                         |
| `source-conflict`              | 資料來源互相矛盾，待核對                     |
| `snapshot-date-unavailable`    | 評估日期未確認                               |
| `applicability-unknown`        | 無法判定是否適用三把尺                       |
| `classification-unknown`       | 產業分類未確認                               |
| `official-pe-unavailable`      | 當日官方本益比無法取得                       |
| `eps-unavailable`              | 近四季 EPS 無法取得                          |
| `revenue-growth-unavailable`   | 無法判定主尺（缺營收年增）                   |
| `fundamental-unavailable`      | 每股基本面無法取得（含 PS 營收或股數未接上） |
| `fundamental-nonpositive`      | 每股基本面為零或負值，無法計算               |
| `nonfinite-result`             | 計算結果無效                                 |

不適用三把尺的標的（ETF／權證／基金）不顯示估值區塊，也不顯示資料不足。

8. **附註列**：殖利率與券商目標放在數線下方的參考列，殖利率逐字前綴「附註・殖利率」，並附截至日；券商目標照契約 9。
9. **讀屏摘要**：`aria-label` 只講主尺、三站與現價位置，位置文字一律取 result 的 `position` 投影（決策 §2，與日報 KPI 同一個判定），例：「主尺本益比，現價位置：上車站～下車安全帶」；`position` 不可判時依 reason：`current-price-unavailable`→「現價無法取得」；`stations-unavailable`→ 沿用第 7 點站牌原因；`station-order-conflict`→「站牌順序異常，待核對」。不講中位合理價、多法疊圖。

**Selector／oracle**（PR-C 新增；兩個 pane 用相同子 selector）：`valuation-numberline`（`data-main-ruler`＝`PE|PB|PS`、`data-basis`＝`standard-v1`）、`valuation-station-board`／`valuation-station-belt`／`valuation-station-pressure`、`valuation-numberline-current-price`、`valuation-peer-ref`（有效時才存在）、`valuation-peer-status`、`valuation-forward-ref`（not-modeled 時不存在）、`valuation-insufficient`（`data-reason`）、`valuation-note-yield`。舊的 `valuation-band-*`、`valuation-numberline-target-price`、`valuation-numberline-summary`、`valuation-numberline-distance` 在 v1 數線中不存在（數量為 0）。

**驗收**（PR-C）：`tests/design-fidelity/holdings.test.jsx` 新增 `describe('Holdings · 契約 11 …')`，逐項斷言以上逐字與 selector；fixture 涵蓋 PE、PB（金融與反推）、PS、單尺、同業有效／不足（N 已知）／資料未取得（N 未知）／名單未建立、前瞻 not-modeled／有模型但未合格／合格、前瞻合格但壓力測試不合格、stations 不足但同業或前瞻合格（參考仍可見）、十五種資料不足 reason、`position` 邊界（每站剛低／相等／剛高、A=B、B=H、A=B=H、缺現價），以及 ETF 不顯示。兩個 persona（`我`、`示範乙`）從持倉真入口開抽屜，375×812 與 1280×900 目視並留截圖。mutation：恢復「三法中位」、恢復 2 尺門檻、恢復券商 marker，各自讓逐字或 selector 數量斷言變紅。

---

### 契約 12 · FinMind 本輪失敗與歷史資料誠實呈現（#1478 · LOCK 先行）

**Source**：issue #1478「要的結果」與 `docs/decisions/2026-06-14-post-close-data-freshness-contract.md` R1–R6。本段是後續 code PR 的目標契約，尚非已實作／已驗收；須先合併本 LOCK，UI 不得同 PR 施工。

**實際範圍**：持倉真入口 `HoldingsPanel` → `useUpstreamHealth(panel='holdings')` → `resolveHoldingsAccuracyGate` → `AccuracyGateBlock`。`resource='thesis'` 是 registry 分類，不表示這是研究分頁。首頁另依 DASHBOARD 契約 10 採用本段逐字 oracle。未掛載的 `HoldingDrillPane` default／`FreshnessCard`、無 production caller 的 `resolveResearchAccuracyGate` 不在此契約，不因本案重新掛載它們；模組的 `TargetReferenceRows` named export 仍被真抽屜使用，不能把整個模組稱為死碼。

#### 12.1 判定與逐字 oracle

判定單位為 **activePortfolioId × stock code × dataset**，不是整個 dossier 或整頁。有其他 dataset 的資料、fallback metadata 非 null、有日期、`hasFallbackSnapshot=true`，都不證明本格有合法歷史。合法歷史指同一範圍中原已保存且通過既有 dataset 形狀／數值與完整性檢查的資料；來源日期是否已知另判。日期未知不自動使原資料失效，有日期也不使非法資料變合法。

本輪 quota／timeout／schema 失敗後，有合法歷史就保留原數值及同筆 provenance，另標本輪失敗；零合法歷史才用零歷史句。錯誤空 rows 不清掉有效 base；錯誤非空 rows 也不能僅因非空就取代 base，仍須驗合法性、範圍與來源日。市場 cache 僅可補缺或以可核對的較新完整來源資料取代 base，較舊來源不能覆蓋較新 base；任一來源日未知而不可排序時保留既有有效 base，不按 fetchedAt／cacheTs／請求時鐘排新舊。健康且語意合法的空結果按原 dataset 契約處理，不一概強留舊值。

下表為兩頁共用的**文字 authority**。日期為 synthetic fixture：原來源日 `2026-10-15(Thu)`，fetch／cache 寫入／請求時鐘故意設為 `2026-10-17(Sat)`；不是行情資料。已知日那一段 `截至 10/15` 必由既有 `<AsOfLabel resolvedTradingDay="2026-10-15">` 輸出（本 fixture `isFallback=false`，本輪失敗不等於已知交易日 lag），不另造日期 formatter；斷言另核 full ISO prop 與該筆來源綁定。若有可核對的 walk-back／lag，照共用 AsOfLabel 的既有 fallback suffix 契約附註，不由 error 推算。

每行先印 code 與 dataset 的既有顯示名稱，再印下表訊息；**訊息節點 textContent 必逐字相同**（日期節點前後無額外空白），原資料值另節點照留。三種失敗必保留來源錯誤分類：quota 不可叫模型額度，schema 不可被預設成 timeout。只有確認為 schema error 的輸入可用 schema 句，未知錯誤不得猜成 schema。

| ID   | 觸發條件：本輪失敗／合法歷史／來源日 | expected 訊息全文                                                              | mutation → 必紅列                                      |
| ---- | ------------------------------------ | ------------------------------------------------------------------------------ | ------------------------------------------------------ |
| H-KQ | quota／有／已知                      | `FinMind 本輪查詢額度已用盡。沿用已保存資料。截至 10/15。本輪未取得資料。`     | 清掉歷史值或把來源日換成寫入日 → H-KQ                  |
| H-KT | timeout／有／已知                    | `FinMind 本輪查詢逾時。沿用已保存資料。截至 10/15。本輪未取得資料。`           | timeout 換成 quota，或以舊 cache 蓋新 base → H-KT      |
| H-KS | schema／有／已知                     | `FinMind 本輪回傳資料格式異常。沿用已保存資料。截至 10/15。本輪未取得資料。`   | schema 退回 api-timeout 預設 → H-KS                    |
| H-UQ | quota／有／未知                      | `FinMind 本輪查詢額度已用盡。沿用已保存資料。來源日期未知。本輪未取得資料。`   | 用 cacheTs 補來源日 → H-UQ                             |
| H-UT | timeout／有／未知                    | `FinMind 本輪查詢逾時。沿用已保存資料。來源日期未知。本輪未取得資料。`         | 用 fetchedAt 補來源日或因日期未知清掉有效值 → H-UT     |
| H-US | schema／有／未知                     | `FinMind 本輪回傳資料格式異常。沿用已保存資料。來源日期未知。本輪未取得資料。` | 用請求時鐘補來源日或 schema 說成 timeout → H-US        |
| H-ZQ | quota／無／不適用                    | `FinMind 本輪查詢額度已用盡。本機沒有可用歷史資料，本輪未取得資料。`           | 將「前一版」接回零歷史分支 → H-ZQ                      |
| H-ZT | timeout／無／不適用                  | `FinMind 本輪查詢逾時。本機沒有可用歷史資料，本輪未取得資料。`                 | 零歷史換成「資料更新中」→ H-ZT                         |
| H-ZS | schema／無／不適用                   | `FinMind 本輪回傳資料格式異常。本機沒有可用歷史資料，本輪未取得資料。`         | 把 metadata-only 當有資料或 schema 換成 timeout → H-ZS |

零歷史三格不得出現「前一版」「沿用已保存資料」或任何來源日期；所有九格不得出現「資料更新中」或暗示會自行補好的承諾。多股／多 dataset 狀態混合時，逐個失敗範圍分行採上述 oracle，保留每筆原數值與其自己的來源日；不能用第一筆 fallbackAgeLabel／日期、其他 dataset 的值或全頁 priority reason 代言。健康資料不附本輪失敗句；如健康來源本就有 fallback，照原 provenance 顯示，不能因本契約改稱新鮮成功。

#### 12.2 Selector 與後續 code PR 驗收

- 現有持倉 gate 邊界為 `[data-testid="holdings-panel-with-rail"] [data-testid="accuracy-gate-block"]`。後續 code PR 在每個失敗資料行提供 `[data-testid="finmind-degraded-row"][data-code][data-dataset]`，訊息節點為 `[data-testid="finmind-degraded-message"]`；日期節點使用 `.as-of-label`，有歷史的值節點須可在該 code／dataset 的資料區核對，不能只測 body helper。
- `tests/design-fidelity/holdings.test.jsx` 後續補 H 九格的 DOM 逐字、值保留、日期與負向斷言；expected 在測試固定寫出，不從 implementation registry／actual 回傳字串生成。已知日另驗正確 full ISO prop，未知日／零歷史不得靠已知日斷言冒充覆蓋。
- 從真 HoldingsPanel／composer 入口，以 FinMind client 失敗 fixture 經 hook 合併與 useUpstreamHealth render，覆蓋 error 空 rows／error 非空非法 rows、metadata-only、較舊 cache 與較新 base、兩來源不可排序、不同股／dataset 混合、兩 persona（我／示範乙）、切組合與 late response。零值若該 dataset 合法，仍屬有資料；非有限數值不得假作零或歷史。健康空結果、健康正常結果各保留負向對照。
- 合併上游錯誤橫幅（`shouldCollapseBanners`）時，仍須在同屏呈現同一判定的逐範圍失敗行；dismiss 只影響通知，原數值旁的來源日與本輪失敗狀態不得一併消失，不改資料、錯誤分類或確認資格。本案僅處理 FinMind 三類失敗，不重寫 auth／model-provider 文案。首頁相同行為見 DASHBOARD 契約 10。
- 上表每個 mutation 由另一方在 code PR 還原錯法實跑並留 row ID／紅燈收據；另驗跨股挪用日期／值、刪除折疊分支失敗行、dismiss 改成功，各有對應混合／折疊／dismiss witness 變紅。375×812、1280×900 從真入口目視留圖：訊息與原值、來源標示同屏可見、正常換行、無橫溢。

**本 LOCK 輪界線**：只新增契約，不新增 UI／測試／確認 reducer。既有 fidelity／anchor gate 綠僅證既有檢查未退步，不證以上九格、接線或 mutation 已驗收。`finmindPromptRuntime` 的確認 reducer 是非 UI 資料判定，其目標規則由 #1478 code PR 承接，不納入本視覺契約。

### 契約 12.3 · FinMind 週日維護不是本輪失敗（PD-8 · 2026-12-03 · 候選修訂，待獨立簽）

**Source**：本人規則「Asia/Taipei 每週日 `[00:00, 07:00)` FinMind 不服務；維護顯示『維護中』，不發故障紅卡」；PD-8 後端把該窗口內的 FinMind 拒絕標成 `degradedMeta.reason = finmind-maintenance`（client state `error.reason`）。

- 維護**不屬於** 12.1 的 quota／timeout／schema 三類：不產生 `finmind-degraded-row`，也不得觸發持倉 `AccuracyGateBlock`（舊行為把它落入 `api-timeout`，畫面寫「FinMind 本輪查詢逾時」，為錯誤陳述）。
- 依 activePortfolioId × code × dataset 判定維護。允許逐檔顯示的模式以中性列 `[data-testid="finmind-maintenance-row"][data-code][data-dataset]` 呈現。壓縮模式只顯示 dataset 和維護訊息，省略股名、股號（含 `data-code`）與逐檔數值。訊息節點 `[data-testid="finmind-maintenance-message"]`；合法歷史、值、來源日判定與 12.1 相同（同一 `readFinmindHistory`），日期仍由既有 `<AsOfLabel>` 輸出。
- 逐字（synthetic 來源日 `2026-10-15(Thu)`）：
  - 有歷史／已知日：`FinMind 維護中（每週日 00:00–07:00）。沿用已保存資料。截至 10/15。`
  - 有歷史／未知日：`FinMind 維護中（每週日 00:00–07:00）。沿用已保存資料。來源日期未知。`
  - 零歷史：`FinMind 維護中（每週日 00:00–07:00）。本機沒有可用歷史資料。`
- 不得出現「本輪查詢逾時／額度已用盡／格式異常」「資料更新中」或任何補資料承諾；不得用紅色（沿用頁面配色）。同頁另一 code／dataset 的真失敗仍照 12.1 顯示並可觸發 gate。
- mutation：維護落回 failure rows／gate、移除中性列、把維護說成逾時、零歷史印「沿用已保存資料」→ 各必紅。

### 契約 13 · 持倉頁承接補齊細節（#881 · 目標契約）

**Source**：NAV／HEADER 契約 11 引用的本人裁決；既有 `HOLDINGS-PAGE-SPEC.md` §0.1「哪幾檔該注意」與 §1 清單結構；本 LOCK 契約 8／9／12、OVERLAY LOCK 的有效 trigger 還焦與取消原則、盤後新鮮度契約 R1–R6。這是 LOCK 第一包，尚未實作或驗收，code 待本 LOCK 合併後另 PR。

#### 13.1 集合、掛載與互動

- **掛載**：持倉頁獨立區段標題逐字為 **「資料補齊細節」**，放在 `HoldingsPanel` 的 `holdings-glance-header` 區塊之後、`HoldingsFilterChipBar` 之前；不放進可能為 null 的 `holdingsFilterBar` slot。list／glance／insider 模式都可達；清單式視覺，不插入持股 row／expanded row 的三槽或增加 row 按鈕。一般進入或切換組合時預設收合，頁首 CTA 導入時展開；同頁資料重算不重設展開狀態。收合時仍顯示標題、N/T/F/K 四句彙總（文字／數字定義如下）及 13.2 適用的區段狀態句，只隱藏逐檔清單與詳情／說明內容。切換按鈕逐字為「展開補齊細節」／「收合補齊細節」，提供 aria-expanded 與 aria-controls；「展開補齊細節／收合補齊細節」與「展開完整詳情 →」共用 `btn ghost` 按鈕樣式（2026-12-24 補 M-5）；篩選／橫幅收合不移除本區段。
- **集合**：沿契約 8 已確認有效持倉集合（finite qty>0、每 code 一列、整組合、不受篩選），只取 activePortfolioId 的目前持股。qty=0 已清倉不列；非法 qty 不猜成清倉或有效持倉，列入「狀態待確認」，不算已確認缺件；同 code 多列先依既有 canonical 持倉 authority 合併判定，不按 dossier 列數重複計數。僅目標價／財報兩類，沿既有標的適用性 authority；ETF／權證等不適用項目不因 null 當缺件。分類、新聞、估值不足不納入；收盤價缺件仍由 `HoldingsIntegrityWarning` 處理，不搬入本區段。
- **可見內容**：允許個股顯示時，每列印代碼、名稱與兩類別狀態，名稱固定「目標價」「財報」，文字依 13.2 表。一檔只出現一列：有至少一類已確認缺件即進缺件清單，另一類未知也印在同列；未知子清單標題 **「狀態待確認」**，只放沒有已確認缺件但存在未知的股票。Header 檔數為缺件清單股票去重數 N；未知不得混算，也不能用未知句取代已知缺件清單。完整缺件清單與 Header 預覽一律依正規化 code 的 Unicode 碼位升冪，未知子清單亦同；不按 locale、實作輸入順序或請求返回先後排序。
- **遮罩分支**：以既有 `isViewModeEnabled('showHoldingsRows', viewMode)` 判定，不靠 persona 名稱硬編。false 時，本區段及 Header 預覽都只印 `待補齊 N 檔`、`目標價缺 T 檔`、`財報缺 F 檔`、`狀態待確認 K 檔`，四句各一個文字節點且 0 也印。N 是缺件股票聯集去重數，T／F 是各類缺件股票數，雙缺各類各計一次但 N 只計一次；K 是有任一未知的股票去重數，可能與 N 重疊。無逐檔列／詳情按鈕，DOM 文字及所有 attribute（含 data-code、title、aria-label）不得含持股 code／name，不能用隱藏 DOM 保留。已齊／無股／未知提示仍依 13.2，不因遮罩變成空目的地。
- **詳情**：允許個股顯示的每列提供一個 **「展開完整詳情 →」**，沿用現有同 code 抽屜的預設開啟位置，不新增抽屜內自動定位；「目標價」對照抽屜既有「估值」，「財報」對照「基本面」。區段說明逐字為 **「可在個股詳情查看已保存資料與來源。」**，不保證上游一定提供原因、不限制既有手動目標價入口、不新增補件工作台。開啟時記住實際觸發控制項及來源表面，不能只以 code 一個 key 覆寫持倉 row 的 trigger；關閉回到該補齊列按鈕。若該按鈕已因補齊／刪股／切組合卸載，依 OVERLAY 既有有效 fallback 與使用者移焦取消原則處理，不回到另一列同 code 按鈕、不偷焦。
- **CTA 焦點**：為 lazy 面板傳一次性、scope 綁定的 focus intent；面板掛載後才捲到區段並聚焦標題（可用 tabIndex=-1），成功一次即消耗。使用者已移動焦點、離開持倉、scope（組合／持股集合版本）改變或被新 intent 取代即取消；不設定時鐘 TTL，不無限 retry，也不在資料重算時重搶焦點。已在持倉頁再次按 CTA 會產生新的有效 intent。

#### 13.2 判定、逐字與資料來源

**已確認缺件**必須同時滿足：該 scope 的 dataset／本機歷史讀取已完成（可成功或已終結失敗，且確認是否有合法歷史）、適用、沒有任何通過既有 dataset 合法性檢查的 entry。讀取未完成、scope 不符或無法判適用性為未知。`freshness='missing'` 是日期等級，不能直接證明無資料；不能用 `fundamentals || 'missing'` 當 presence。合法值但無日期仍是有資料，印「來源日期未知」。本機讀取已完成且零合法歷史、本輪又失敗，仍為缺件並附契約 12 H-Z\*，不能藏成未知。合法歷史、本輪失敗或較舊時保留原值與 provenance，按契約 9／12，不冒稱缺件；合法零值依原 dataset 契約判，非有限值不假作零。

每列兩個類別各有 `[data-dataset="target"]` 或 `[data-dataset="fundamentals"]` 節點；主文字 `{類別}：{下表逐字}`，資料值／來源／錯誤訊息放另外節點，不拼成新的錯誤分類。

| data-state       | 可見狀態逐字   | 使用條件與補充文字                                                                                                                                                                                                                                                   |
| ---------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `missing`        | `缺少可用資料` | 已確認缺件；若本輪失敗，財報失敗附契約 12 對應 H-Z\* 原句，目標失敗保留既有來源錯誤分類，不暗示自動補齊。                                                                                                                                                            |
| `failed`         | `這次沒抓到`   | 非 quota/timeout/schema 的一般抓取失敗（如 HTTP 502／`analysis-unavailable`）且無合法資料時，顯示「財報：這次沒抓到，按重試」並附重試鈕，不得誤稱「缺少可用資料」（2026-12-24 補 H-15）；彙總僅在 >0 時加印「財報這次沒抓到 N 檔」。                                 |
| `unknown`        | `狀態尚未確認` | 尚未載入、適用性／狀態未知；不算已確認缺件。非法 qty 的股票其兩類都為 unknown。                                                                                                                                                                                      |
| `available`      | `已有可用資料` | 有合法當期或歷史；保留值與來源日，百分比欄位（營收年增／月增、毛利率、ROE）加 `%` 並將已知期別附於該指標旁（例：`營收年增率 10%（2026-11）`）；無任何期別時才另印 `來源日期未知`（2026-12-24 補 S-3）。財報本輪失敗仍維持 `sourceDay: null` 並附契約 12 H-K*／H-U*。 |
| `reference-only` | `僅供參考`     | 只適用目標價，沿契約 9：有限正值觀測但無合格來源不計目標缺件；日期／來源參考原句亦沿契約 9。                                                                                                                                                                         |
| `not-applicable` | `不適用`       | 經既有 authority 確認不適用，不算缺件或未知。                                                                                                                                                                                                                        |

上表僅定主狀態字樣，不覆蓋契約 9 的資格／參考句或契約 12 的錯誤全文。只有 reference-only 且財報正常 → 缺件 0；reference-only 且財報缺件 → N=1、只計財報。完整清單不截成 6 筆，也不隨持倉篩選漏項；Header 預覽沿相同主狀態字樣，不能以缺目標價的 fallback 代替其他狀態。

**區段狀態**：已確認無缺件且無未知 → **「目前持倉沒有待補齊資料。」**；已確認無任何持股（不是只因有效 qty 集合為空）→ **「目前沒有持股，沒有待補齊項目。」**；全域尚無法判定或 N=0 但有未知 → **「補齊狀態尚未確認。」** 並在有逐檔資料時列未知子清單。N>0 且有未知時保留缺件清單並另印未知狀態，不能顯示成功句。Header 僅 N>0 提醒，純未知不另造缺件提醒。點 CTA、關提醒、切頁不改資料確認資格。

**來源／日期**：Header 和本區段消費同一份 scope 綁定的展示判定（activePortfolioId、持股集合／版本、dataset 讀取終態及來源），不從截斷 workflowCue.items 重建。不改既有 target-only 欄位；OperatingContextCard／composer next-action／overview 的原計數語意與文案為回歸表面，財報單缺不能灌入舊目標價計數。切組合、增刪股或晚到回應均重新核 scope。

R1／R2 的歷史保留由原資料 producer 完成，不新增「抓 today」；不能因本期無值清掉其他合法資料。**目標價報告日期**沿契約 9 的 `formatTargetReportDay`（完整西元年＋星期），不送進 AsOfLabel、不按交易日 walk-back，週六報告日保留原日。**財報期別與其原來源資訊**沿既有個股詳情的基本面來源口徑，不把期別換成交易日。**契約 12 的財報本輪失敗訊息**仍用該契約規定的 `<AsOfLabel>` 顯示已保存來源日／fallback suffix；這是附帶的來源日，不替代財報期別或券商報告日。未知日期明示未知，禁止拿 today／fetchedAt／另一類別日期補上，不另造 formatter 或把來源日硬轉交易日。

**後續 selector**（目標，非現行已有）：區段 `[data-testid="holdings-completion-details"]`、標題 `holdings-completion-heading`、逐檔 `holding-completion-row`（允許個股顯示時另附 data-code）、逐類別 `holding-completion-dataset`（data-dataset 與 data-state 如表）、詳情按鈕 `holding-completion-open-detail`、展開按鈕 `holdings-completion-toggle`、區段狀態 `holdings-completion-status`、彙總 `holdings-completion-aggregate`。除區段 selector 外，這些名稱均表示 data-testid 值；遮罩分支不產生逐檔 selector／data-code。

#### 13.3 第二包 code 的驗收與停點

- `tests/design-fidelity/holdings.test.jsx`／nav fidelity 釘上述逐字／enum／selector。矩陣：目標單缺、財報單缺、雙缺去重、>6檔、已齊、無股、純未知、已知缺件＋另一檔未知／同檔另一類未知、不適用、reference-only＋財報正常／缺件、合法歷史／來源日未知、本輪失敗＋有／無歷史、cold store 未載入、qty=0／非法 qty／同 code 多列。財報合法值缺日期不計缺件；週六報告日 synthetic fixture `2026-10-17(Sat)` 逐字不變。expected 固定於測試，不從 implementation actual 生出。
- 真 runtime／composer → Header CTA → HoldingsPanel／抽屜，覆蓋兩 persona、所有 list／glance／insider 模式、scope／late response、CTA 前補齊、已在持倉、增刪股、篩選與橫幅收合；驗 lazy heading 一次性焦點與使用者移焦取消。從補齊列開關抽屜，在同 code 持倉 row 已展開／被篩掉兩種情境都回到補齊按鈕；觸發點卸載不偷焦。示範乙／遮罩分支驗 Header／區段所有 DOM textContent 與 attribute 無 code／name。一般進入（不經 CTA）與切組合預設收合、摘要／狀態仍可見；手動展開／收合與同頁重算保持狀態；新 intent 取代／scope 改變會取消舊焦點，延遲載入不受任意 TTL 影響。只缺財報沒有「重新整理目標價」，有目標缺件才可執行既有目標 refresh，不稱補財報。
- 回歸矩陣：財報單缺時，OperatingContextCard（事件／觀察股）及 composer next-action 與 overview「需要補充」仍為原目標價判定，不新增財報筆數；Header／本區段則正確顯示財報缺件。原目標價集合可能含 qty=0 或 freshness 日期缺失，不能假定是新清單子集；OperatingContextCard default 分支依 NAV 契約 11 把泛稱缺資料的徽章改成明指目標價的逐字，其餘原計數／next-action／overview 文案不改；home 分支不是這兩頁的實際 consumer，不測它冒充接線。
- 真瀏覽器只連 `http://127.0.0.1:<port>`，375×812、1280×900 由頁首留圖：文字可讀、長名稱／雙缺換行、無橫溢、抽屜可開／可還焦、手機高亮同頁；遮罩仍可看彙總而不洩股。
- 另一方實跑以下 mutation，每條對應前列矩陣／接線 witness：research 路由、目的清單截成6筆、只篩目標價、雙缺算兩檔、舊組合 payload、合法歷史當缺件、reference-only 算缺件、未知混入缺件、有未知卻印成功、用 freshness grade 當 presence、遮罩洩 code／name、抽屜還焦到錯表面、目標日期送 AsOfLabel、舊 target-only 欄位改吃新判定、default 徽章退回泛稱「資料沒補齊」。逐條留紅燈收據，不只列測試名稱；依鐵律 11 補五欄與既有 CLI／CI gate 接線才可聲稱 code 完成。

**本輪界線**：只改 NAV／HEADER 契約 11 與本契約，不改 UI／producer／測試。既有 fidelity／static 綠只證舊檢查未退步；不表示 #881 已修復，也不關 issue。本 LOCK PR 不 merge；code 須等 LOCK 合併後另案接續。

### 契約 15 · 除權息標註（第四批 C · 2026-12-26）

所有文案唯一來源為 `src/lib/exRightsNote.js`，元件不得自組字串；字級與顏色沿用現有小字樣式（`text-xs` / `C.textMute`），不加新顏色；**成本、股數、損益、報酬率、停損規則一律不改**。日期跟著畫面資料日（`resolveLastTradingDayKey`），禁用 `new Date()`；金額最多印到小數四位並去掉尾端 0。

| 位置 | 情境 | 逐字 |
| --- | --- | --- |
| 持倉清單列小標 | 現金單筆／現金多筆／配股／都有／未知 | `除息 3.5 元`／`除息共 5 元`／`配股`／`除權息`／`除權息` |
| 個股詳情，成本下面一筆一句 | 現金／現金金額不明／配股／同時／種類不明 | `8/12 除息 3.5 元，成本沒有扣這筆。`／`8/12 除息，金額不知道，成本沒有扣這筆。`／`8/20 配股，每千股配 50 股，股數要自己加。`／`8/20 除權息，現金 1.5 元、每千股配 50 股，成本沒有扣，股數要自己加。`／`8/20 除權息，內容不知道。` |
| 持倉頁累積合計旁 | 有股息、有配股、有內容不知道、有成交日期看不懂（只印有的那幾段，以「；」連接） | `累積損益沒有算進 3 檔的股息；2 檔配過股，股數要自己加；1 檔除權息內容不知道；1 檔成交日期看不懂，除權息沒有標。`（現金金額不知道仍算股息那一段；成交日期或股數看不懂的那一檔不標小標、不寫詳情、不計入前三段與今日） |
| 持倉頁今日合計旁 | 畫面資料日剛好有持股除權息 | `1/4 有 1 檔除權息，這天的漲跌可能含除權息。` |
| 上面兩合計旁 | `status: 'missing'` 或 API 失敗／某市場缺 `from` 或 `from` 晚於起算日隔天／`through` 落後前一個交易日／起算日 `null` | `除權息資料還沒收到，累積損益可能少算股息。`／`除權息資料只到 12/28，之後有沒有不知道。`／`不知道從哪天算起，除權息沒有標。`（中間漏抓時已抓到的小標照印；非 `me` 自建組合不發伺服器請求，前端直接印 `不知道從哪天算起，除權息沒有標。`） |
| 只看合計組合 | 固定顯示（不看資料、不發伺服器請求）；今日合計旁不印 | `累積損益沒有算進股息和配股。`（禁出現代號、名稱、幾檔、每股幾元） |

權證與 `rights-issue` 不標。375px 寬手機上，清單小標不撐高成兩倍，也不蓋到損益。

---

## 紅線（do NOT do）

1. **No alpha-wash signal pill** — solid only.
2. **No card-grid row layout** — explicit column template only.
3. **No 4+ expanded slots** — exactly 3 (cost/price, value-share, AI observation).
4. **No 「寫理由」/「編輯論述」 button on the row** — that lives in the drawer (Layer 3).
5. **No tone-colored text on the signal pill** — bone-soft only so the pill reads as a stamp.
6. **抽屜新聞空態不得自寫原因／狀態文案** — 不得在沒有同源 coverage 原因時宣稱沒有新聞。

---

## Refs

- Decision: `docs/decisions/2026-06-11-design-fidelity-gate.md`
- BG audit: `docs/decisions/2026-06-11-bg-audit-followups.md` PR-A
- Canonical: `docs/design-handoff/2026-06-09設計交接檔/project/v2/holdings.jsx:555-590`
- Existing tests to harmonise: `tests/components/HoldingsTable.test.jsx`
