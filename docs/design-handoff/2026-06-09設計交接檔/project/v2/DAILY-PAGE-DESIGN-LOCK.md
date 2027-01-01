# DAILY · 收盤分析 視覺契約 · LOCK

**Authority**: `panes.jsx:833-1488` (DailyReady canonical render) + `DAILY-PAGE-SPEC.md`
**Last reconciled**: 2026-12-26(Sat)（PD-86：倒數終點改成下一個交易日 22:35，見 D342 與 10.8）； 2026-12-26(Sat)（PD-80：契約 7 改為純瀏覽器列印頁，移除伺服器 VM PDF POST 與 localStorage fallback 分流）； 2026-11-24(Tue)（#1124 step 2：契約 10.4 已落地，未改任何新句）； 2026-11-24(Tue)（#1124 step 1：契約 10 no-promise 條款、狀態詞與逐句替換表；附表 `DAILY-PAGE-NO-PROMISE-INVENTORY.md`）； 2026-11-02(Mon)（#1631 本人選 A：契約 9 鎖定跨狀態同頁歷史命中率，UI 另案實作）； 2026-10-14(Wed)（估值三把尺 STANDARD-v1：契約 1 新增「估值站牌」KPI；LOCK 先行，後續 PR 落地）； 2026-10-10(Sat)（#1170 目標日期／來源目標契約，後續 PR 落地）； 2026-06-11 by Claude against `panes.jsx` @ 2026-06-09 handoff
**Test**: `tests/design-fidelity/daily.test.jsx`

---

## 必過的視覺契約

### 契約 1 · KPI strip = 3 cells，市場數據類 lbl

**Source**: `panes.jsx:843-846` (台積電 / 順風 example)

```js
kpis: [
  { lbl: '外資買超', val: '+39.4億', cls: 'pos', sub: '連 7 買' },
  { lbl: '法人目標', val: '$1,150', cls: '', sub: '中信投顧' },
  { lbl: '季線', val: '$967', cls: '', sub: '站穩 8 日' },
],
```

**契約**:

- KPI strip **必須 3 cells**（不是 4，不是 2）
- 每 cell = `{lbl, val, sub}` triple
- `lbl` 必須是「**市場數據 / AI 推理證據**」類:
  - 允許: 外資買超 / 外資賣超 / 法人目標 / 季線 / 季線支撐 / 殖利率 / 除息月份 / 法人持股 / 融資餘額 / 建議停利 / 累計虧損 / 產業對比 / 機會成本 / 停損距離
  - **禁用「用戶帳戶」類**: ~~今日 P&L~~ / ~~ChgPct~~ / ~~部位~~ / ~~日期~~ — 那是 Dashboard 的事
- 圓圈內的 `今日 +3.20%` + `權重 28%` 是 **card 左欄**（不是 KPI strip）
- **（2026-10-14 補，估值三把尺 STANDARD-v1）** 允許標籤新增「估值站牌」。估值類 KPI（現行 `StockBreakdownSection` 的「殖利率優先 → PER fallback」那一格）改用 v1 result（`docs/decisions/2026-10-14-valuation-rulers-v1.md`）：`lbl`＝「估值站牌」；`val` 逐字取 v1 result 的 `position` 投影（決策 §2 寫定比較式、等號與三站重合的歸屬；日報、數線、讀屏、print 共用同一判定，不各自比較），只會是「低於上車站」／「上車站～下車安全帶」／「下車安全帶～高壓站」／「高於高壓站」其中一個；`position` 不可判（缺同日現價）時 `val`＝「資料不足」、`sub`＝「現價無法取得」，不用舊日現價補，也不影響 stations 本身；`sub`＝「{主尺} 主尺・截至 {M/D}」（主尺用 PE／PB／PS）。stations 不可用時，`val`＝「資料不足」，`sub` 用 HOLDINGS 契約 11 的原因文字。殖利率與法人目標仍是允許的市場數據標籤，但**不能拿來當估值格**，也不能在 v1 資料不足時補位。舊報告（legacy basis）照原樣顯示，不套 v1 標籤。
- **（2027-01-02 補，PD-103 法人連續買賣缺值）** 「外資買賣超」KPI 格與法人證據列在有法人資料列但最新一日該項數字為 `null`（讀不到）時，分別顯示 `val`＝「資料不足」（`sub`＝「三大法人」）與「法人買賣超：資料不足」，不得誤報「無連續」或「無連續買賣」；僅在最新一日數字確為 `0`（含既已存好的舊報告）時顯示「無連續」／「法人買賣超：無連續買賣」。有其他法人連續買賣時，證據列保留有效的那幾項；沒有任何有效方向、又有缺值時，才寫「法人買賣超：資料不足」。

**Why**：KPI strip 是「AI 為什麼判定為順風」的證據展示，不是「用戶今天賺多少」。Per `DAILY-PAGE-SPEC.md §3` 三層資訊架構，KPI 屬於「決策依據」層，不是「情境感知」層。

**Test selector**: `[data-testid="stock-breakdown-kpi-grid"] [data-kpi-label]`

### 契約 2 · 卡片 layout = 左 1/3（情境）+ 右 2/3（AI 判定 + 證據）

**Source**: `panes.jsx:1295-1486`

```
┌────────────┬───────────────────────────────────┐
│ 01  2330   │ AI 判定為 <span 橘>順風</span>，   │
│ 台積電     │ 外資買超權值核心，主升段未走完。  │
│ 順風 ·     │                                     │
│  加碼有理  │ AI 判讀為 順風。外資買超 96 億...  │
│            │                                     │
│ 今日 +3.20%│ ┌──────┬──────┬──────┐            │
│ 權重 28%   │ │ 外資 │ 法人 │ 季線 │            │
│            │ │ 買超 │ 目標 │      │            │
└────────────┴──┴──────┴──────┴──────┴────────────┘
```

- 左欄有左邊 4px border bar，**5 種狀態各自一個顏色**（per 契約 3 verdict-color map，**不可塌成 3 色**）：
  - 順風 / pos → `var(--cta)` 橘
  - 熱 / hot → `var(--cta-soft)` 金（追價過熱的警示變體）
  - 逆風 / warn → `var(--ink)` 黑
  - 危險 / neg → `var(--negative)` 深灰
  - 穩 · 平盤 · 觀察 / neutral → `var(--iron)` 灰
- 🔴 **不准全部同色（monochrome · 禁用「全黑」per 契約 3）**：兩個歷史回歸都在此——
  1. **熱/逆風/危險 塌成同色**：`resolveSignalTone` 曾把 `熱`+`逆風` 都歸 `warn`、CSS 又把 `neg`+`warn` 都塗 `ink` → 下跌日（每檔不是 熱 就是 逆風）整頁全黑。修法：5 態 5 色（見上）。
  2. **degraded 列塌成灰**：AI 未跑完（fallback/error 列）每檔仍須**依今日漲跌**著色（漲 ≥1% 順風橘 / 跌 ≤−1% 逆風黑 / 平盤灰）；`ai-batch-failed` 例外維持 warn 黑 +「點重試」。
- **Test lock**: `tests/design-fidelity/daily.test.jsx` §「契約 2 個股拆解 renders per-state tone colours」——(a) 5 個 `data-tone` 的 `border-left-color` 必須互不相同（pos=cta · hot=cta-soft · warn=ink · neg=negative · neutral=iron）；(b) 全是 熱/逆風/危險 的下跌日必須產生 3 種 `data-tone`；(c) 混合漲/跌/平的 fallback 列 ≥2 種 `data-tone`。
- 左欄寬 ~33%，右欄 ~67%
- 序號 `01` / `02` 是兩位數補零

### 契約 3 · verdict 判定字必須染 verdict 色

**Source**: `panes.jsx:1428`（原含「AI 判定為」lead-in）

> **「AI 判定為」lead-in 已移除（2026-06-11 · user: 冗詞）**：每張卡都重複「AI 判定為」太冗，刪掉。heading 直接由 colour-coded 的 verdict 字開頭。判定字的**染色規則照舊**（下表 5 色），只是少了前綴。

```jsx
;<span style={{ color: verdictColor }}>{stock.verdict.word}</span>
{
  stock.verdict.tail
}
```

verdictColor 對照表：

| verdict.word | color                  | 對應 signal |
| ------------ | ---------------------- | ----------- |
| 順風         | `var(--cta)` 橘        | 加碼有理    |
| 熱 / 熱風險  | `var(--cta-soft)` 金   | 觀察追價    |
| 穩 / 穩風    | `var(--iron)` 灰       | 持續持有    |
| 逆風         | `var(--ink)` 黑        | 檢查停損    |
| 危險         | `var(--negative)` 深灰 | 已破停損    |

> **熱 用 `cta-soft` 金（2026-06-11 supersede）**：原 mockup 把 熱 也寫 `var(--cta)`（與 順風 同橘，僅備註「warning 變體」）。但這讓 順風/熱 同色、且配合下面的「5 態 5 色」紀律，改用 `cta-soft` 金把「過熱追價」的警示語氣具體化，與 順風 的「加碼有理」橘區分。**此處 DAILY-LOCK supersede `panes.jsx:1331` 的 3-色 borderColor**（pos→cta / neg·warn→ink / else→iron）——那個 3-色 collapse 正是 2026-06-11 下跌日全黑 live bug 的來源，已作廢；以本契約 5 態 5 色為準（border + verdict-word + signal 三個 surface 都要套）。

**禁用**: 全黑、全灰、無色強調 — 那會把產品語氣壓平。下跌日（全 熱/逆風）若每檔同色 = 違反本條。

### 契約 4 · Lead 文案 `<em>` 強調市場數據

**Source**: `panes.jsx:842 / 856 / 870`

```js
lead: '散熱題材一日噴 <em>+5.4%</em>，AI 判定為熱風險訊號。融資增 12%、外資只買 0.8 億 — 散戶在追，這種波段你已賺一段，<em>不建議追價</em>，等回測 5 日線。'
```

- `<em>` 包數字 / 動作建議
- `<em>` 不是 italic，是「強調」字重 + 顏色（per `DESIGN-SYSTEM.md`）

**Shipped implementation** (PR-B 2026-06-11): use Markdown-style `**bold**`
in the AI verdict string; `renderLeadWithEmphasis()` parses lexically and
emits `<em class="lead-em" data-testid="stock-breakdown-lead-em">`. NEVER
`dangerouslySetInnerHTML` — AI strings are untrusted, the parser only
emits React nodes.

CSS: `.lead-em` = `font-style: normal; font-weight: 700; color: var(--cta)`.

**Test selector**: `[data-testid="stock-breakdown-lead-em"]`.

### 契約 5 · serif font 用 Noto Serif TC + ink-soft + max-width 520

**Source**: `panes.jsx:1431-1441`

```jsx
<p
  style={{
    marginTop: 13,
    fontFamily: "'Noto Serif TC', serif",
    fontSize: 14,
    lineHeight: 1.75,
    color: 'var(--ink-soft)',
    maxWidth: 520,
  }}
/>
```

**Hard rules** (BG audit wf_9535e63d PR-B):

- 判定句、lead 文案 必須 REAL serif (`'Noto Serif TC', serif`).
- The `.serif` className in this codebase ACTUALLY resolves to
  `Noto Sans TC 900 sans-serif !important` (legacy v2 carve-out). The
  lead `<p>` therefore needs `.stock-breakdown-ai-body` to OVERRIDE
  with `!important` so the real serif wins.
- `color: var(--ink-soft)` (softer than the h4 above).
- `line-height: 1.75` + `max-width: 520px` — editorial measure.

**Test selector**: `.stock-breakdown-ai-body` computed styles match.

### 契約 6 · Empty-filter copy = canonical editorial line

**Source**: `panes.jsx:1163` (empty-filter empty-state):

> 這個分類今天沒有異動 — 切換上方標籤看其他。

**Hard rule**: when no rows match the active filter, the empty state
renders the EXACT canonical copy. Prior shipped 「本筆刻沒有符合篩選的個股」
contained a typo (`本筆刻` instead of `本時刻`) AND diverged from the
editorial line. BG audit wf_9535e63d HIGH-visibility user-facing typo.

**Test selector**: `[data-testid="stock-breakdown-filter-empty"]`.

### 契約 7 · 列印的持股 vs 0050（PR-HPI-6 生效）

**生效範圍**：PR-HPI-6 merge 時生效。之前 print 仍走現行 X1 路徑。

**Authority**：HPI decision §1.1、§5，v32，v33；`docs/decisions/2026-06-03-daily-surface-selector.md` §3（renderContext，同 PR-HPI-5 改）。

**等待上限（保留現行 1200 ms）**：`BENCHMARK_GATE_TIMEOUT_MS = 1200` 的有界 gate 保留，改看 HPI hook：hook `idle`／`loading` 且未逾時 → 列印按鈕與 handler 不列印；逾時 → 照常列印日報，比較狀態記為 `timeout`。缺 HPI wiring 時也走同一個 1200 ms gate（不得沿用現行 `x1Benchmark == null` 就跳過 gate 的寫法），到期才列印。不得無限等待，也不得因 HPI 不可用而擋下整份日報。

**一次正規化、兩處共用（2026-12-26 改為純瀏覽器列印）**：列印當下把 HPI 狀態正規化成 `renderContext.holdingsPriceIndex`：
`{ status:'admitted'|'unavailable'|'timeout'|'error', reason, latestDate, previousDate, portfolioReturnPct, benchmarkReturnPct, diffPct, excludedWarrantCount, disclosures:[四個 token] }`。
伺服器端 VM PDF POST（`/api/daily-report-pdf`）已退役，改以瀏覽器列印頁（`public/daily-report-print.html`）為唯一路徑；點擊當下同步寫入 `writeDailyPrintPayload`（localStorage）並立刻開列印頁，`public/daily-print-render.js` 只 render 這同一份已正規化 payload object，不從當時 hook／exportCtx 重新取快照或重算 HPI；print 頁不 fetch。

- `admitted` 的條件：`admitHoldingsPriceIndex(state).vsBenchmark.admitted` ∧ 日期鍵相同 ∧ 揭露有效 ∧ 組合相同：
  - **日期鍵**：先將 `renderContext.reportDateKey` 與 `state.data.vsBenchmark.latestDate` 各自驗證並正規化成同一個 `YYYY-MM-DD` calendar date key，再比較；任一鍵缺失／無效或兩鍵不同 → `unavailable`／`report_date_mismatch`，不得以字串原值直接比較，也不得以今日日期補缺。`latestDate` 的原始 ISO 值保留供顯示。原因在正規化比較當下決定，不從已正規化後的 `latestDate:null` 反推。
  - **揭露**：四 token 恰各一次且順序正確、`excludedWarrantCount` 為非負整數；否則 `unavailable`、數字全 null（admission 函式不驗 disclosures）。
  - **組合**：`holdingsPriceIndex` 所屬 `portfolioId`、`renderContext.portfolioId` 皆等於同一 `activePortfolioId`；不相等時比較 `unavailable`，不把別組合數字印入本日報。
- 數字欄只在 `admitted` 時有值；其他狀態全 null。

**文案**：

- admitted：標題「持股價格 vs 0050（未含股息／現金）」；內容「持股 {portfolioReturnPct}｜0050 {benchmarkReturnPct}｜差 {diffPct}pp」（兩位小數、帶正負號）＋「截至 M/D」（`latestDate`）；下方 §1.1 四句逐字、固定順序（權證數只填 `excludedWarrantCount`）。
- `report_date_mismatch`：「持股 vs 0050：這份日報的日期與可核對的價格比較日期不同，不列入。」
- 其他非 admitted（`timeout`／`unavailable`／`error`）：「持股 vs 0050：列印當下尚無可核對的價格比較。」
- 只看合計（`viewMode === 'insider-compressed'`）時，上述四句的 `0050` 改寫為「大盤」。
- 非 admitted 一律不印任何比較數字、不印「跑贏／落後／同步於」。

**KPI「今日損益」副標只剩單日非比較**：`buildKpiTodayPnlSub` 不再折入 benchmark（刪「跑贏／落後／同步於 0050 ±x.xxpp」與「基準暫無」）；副標只印 payload 自己的今日損益 `±x.xx%`（或 `--`）。比較只出現在上面那一段，全份 print 不得有第二套相對數字。

**Test（PR-HPI-6 · 2026-12-26 更新為純瀏覽器列印）**：`tests/components/dailyPdfExportButton.test.jsx`＋print renderer 測試：admitted／unavailable／timeout／error／report_date_mismatch 各一；1200 ms 內按鈕不列印、逾時後列印且為 `timeout`；點擊當下零等待同步寫入 localStorage payload 並開啟列印頁（零 `/api/daily-report-pdf` 請求）；KPI 副標在 admitted 時也不含 0050；owner 與 9990 各驗 localStorage payload 與 print renderer 一致性（`portfolioId` 一致，不一致 → `unavailable`）；日期鍵：同日斜線／連字號 → admitted、不同日 → mismatch、任一鍵缺失／無效 → fail closed；揭露：缺、重複、未知、錯序、權證數無效 → unavailable；缺 HPI wiring → 1200 ms 後 `timeout`。

---

### 契約 8 · 法人目標 KPI、證據、摘要與列印（#1170）

**Authority**：HOLDINGS LOCK 契約 9；本人 2026-10-10(Sat) 裁決。以下為後續讀側 PR 目標。

契約 1 的三格 KPI 與市場資料分類保留；「法人目標」有數字的條件改為共用資格通過。只有未知或 legacy evidence 時 KPI 值為「—」，副標「目前無可核對的券商共識」；不得從 latestTarget／第一列／updatedAt fallback 重新算目標均值、百分比或新鮮度。合格 target 的距離仍須現價與截至日完整。逐筆未知觀測可在證據參考區顯示，必帶「報告日期不明」及出處，不加入券商均值。

同一規則覆蓋 `StockBreakdownSection`、`DailyReportSummary`、`dailyPrintPayload`、`weeklyReportExport`、日報 prompt 與封存 financialEvidence 的讀取；舊日報不回寫。沒有逐筆來源的舊 aggregate／evidence 不因它已有 upside 數字而放行。Prompt 把可操作集合與未知參考分開，明示未知不作推論依據。

**Selector／oracle**：`stock-breakdown-kpi-grid` 仍恰三格；`stock-breakdown-kpi-cell` 的「法人目標」未知時值／副標如上；`stock-breakdown-evidence-strip` 若列未知參考，該段必帶日期狀態與來源且無距離。螢幕、摘要、PDF／週報文字與自然日報 producer 的同一 fixture 都驗；列印 oracle 從既有獨立 fixture 制定，不從 production actual 生成 expected。變更未知值不得改變 KPI／目標結論，舊 cached evidence 不可繞過。

共識若含owner-attested，該KPI／目標判斷同區顯示「含本人登錄 N 家」，N按實際貢獻distinct firm；prompt／print傳相同成分，不假稱全為機器核對。

---

### 契約 9 · 歷史命中率同頁展開，跨 ready／waiting 可達（#1631 · 目標契約）

**Authority**：[本人 2026-11-02(Mon) 選 A](https://github.com/qw2811569/portfolio-dashboard/issues/1631#issuecomment-6573335066)；`DAILY-PAGE-SPEC.md` §4.4／§8 第 5 項；盤後資料新鮮度 R1–R6。這是後續 UI PR 的契約，不宣稱現有入口或測試已履約。

#### 9.1 入口、目的區與組合 scope

- 按鈕逐字 **「歷史命中率」**；目的地是目前組合的收盤分析 `daily` **同頁展開區塊**，標題逐字 **「歷史命中率（最多 30 筆）」**。預設收合，點擊展開並使區塊可見、焦點移至可聚焦標題；再點收合、焦點回按鈕。按鈕提供 `aria-expanded`／`aria-controls`，鍵盤可操作，區塊 id 常駐 DOM，以 `hidden` 收合。
- **ready、waiting 都有可操作入口**，partial 同樣適用；涵蓋 router 的 `waiting`／`partial-gate`／`partial`／`ready`／`legacy` 全部五種 variant（含示範乙 ready 實際走的 legacy）。waiting 接既有按鈕，其他 variant 的行動區加入同名入口，原動作保留。新區不受 `canShowHitRate`、當日日報 ready、選定日報或「查看儀式後設」控制；移除 `handleViewHistory` 的 `setTab('research')` fallback，不跳籌碼、持倉或其他頁。
- 「我」與「示範乙」**沿用各自現行顯示政策，不新增 persona 差異**：命中率是組合層級，兩者均可看日期／狀態／百分比與命中數÷可評分項數；`insider-compressed` 仍不顯示個股細節，DOM／attribute 不得含個股代碼、名稱或逐項評語。逐項核對只提供彙總數，不藉本區放寬遮罩。示範乙 waiting 的遮罩後 `archive=[]` 不是零歷史，必從同組合歷史確認狀態取得安全的組合層級投影。
- 資料、期間與截至日只屬目前組合；切組合時立即清除前組合展示 payload，晚到回應不得回填另一組合，不以跨組合歷史湊 30 筆。

#### 9.2 資料資格、日期與最多 30 筆

**先確認盤後來源資格，再沿用既有去重／上限／評分**。R2 資格不是評分公式。搜尋範圍只限目前組合現有上游歷史窗：前端 `HISTORY_ENTRY_LIMIT`（`src/constants.js`／`src/lib/reportUtils.js`）與伺服器 `ANALYSIS_HISTORY_LIMIT`（`api/_lib/analysis-history.js`）目前皆為 **30 筆 normalized entries**，t0／t1 各占一筆，不保證涵蓋 30 個交易日。本契約不擴大保留層；若要調高上限，另開資料層 issue 並盤點受影響使用者。只對這個窗內的已確認歷史集合做下表 admission，再以 `src/lib/dailyReportComposer.js` 的 `dedupeHistoryReportsByDate`／`hitRows`（裁示基準 `4e076b754d1b3c9090f48dec9a027b31df9f6641`，274–300 行）按既有日期鍵去重、canonical priority 選同日版本、維持既有輸入順序取**最多 30 筆，非 30 日曆天**。日期有間隔不補假紀錄；合格但無法評分的紀錄照占名額，不再向前湊滿 30 筆可評分。被擋的來源只作不含數值的限制說明，不混入命中率日序／平均，也不表示零歷史。

日期雙軌明定：去重鍵仍是 composer `normalizeReportDate`（`date → marketDate → createdAt`）；顯示／資格的**來源交易日**用 `dailyReportContract.js` 的 `reportDateKey` 優先序（`marketDate → displayDate → date`），正規化為有效 `YYYY-MM-DD`，並由共用日曆確認。只有 `createdAt`、日期無效／非交易日／晚於 serverToday，或去重鍵與來源日正規化後不同，均列「來源日無法確認」，不發布數值。不得用 `hitRows.label` 的截年字串或序號當日期；逐筆顯示完整西元年與星期，歷史區 `<AsOfLabel>` 另依共用格式。

| 來源情形                                                                                                                    | 資格與逐字限制／狀態                                                                                                                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 來源日通過，`!isDiagnosticDailyReport(r)` 且 `getReportUsableTier(r) !== 'unusable'` 且 `isFinmindConfirmedDataComplete(r)` | 合格完整盤後紀錄。沿用 `dailyReportContract.js` 現有 helper，不另造 AI status 判斷。完整資料的證據是既有 FinMind confirmed／coreConfirmed／fullConfirmed 標記與數值列，tier／日曆或階段名稱本身不是證據。                                                     |
| `t0-preliminary`／`t1-confirmed`／legacy                                                                                    | 階段本身不決定資格；通過上一列才納入，狀態一律先放 stage 標籤，分別為「初步」／「已確認」／「歷史紀錄」；缺 `analysisStage` 視為 legacy，標「歷史紀錄」。同日版本仍遵循既有 tier 優先、再 stage 的 canonical comparator，不改成一律 t1 優先。                 |
| 只有 AI 失敗，但完整 FinMind 數值已確認                                                                                     | 保留既有 helper 的 DATA_ONLY 例外，不一概當失敗排除；DATA_ONLY 時在 stage 標籤後接「 · 盤後數值完整，AI 分析失敗」（如「已確認 · 盤後數值完整，AI 分析失敗」；缺 stage 為「歷史紀錄 · 盤後數值完整，AI 分析失敗」），有既存可評分值才顯示，否則「無法評分」。 |
| explicit diagnostic、pending／running 或其他 unusable                                                                       | 不發布數值，限制句「部分紀錄未完成或屬診斷資料，未列入命中率」。部分 live 同樣不得冒充完整快照。                                                                                                                                                              |
| 來源日不能確認                                                                                                              | 不發布數值，限制句「部分紀錄來源日無法確認，未列入命中率」。                                                                                                                                                                                                  |
| 非 diagnostic／非 unusable，但無完整盤後證據（含舊紀錄缺確認標記）                                                          | 不猜完整，不發布數值，限制句「部分紀錄盤後資格無法確認，未列入命中率」。                                                                                                                                                                                      |

限制句只看上游歷史窗內「沒有任何合格版本」的日期，日期以 composer 正規化去重鍵為準；連去重日期都沒有的紀錄，每筆各自算。同一天已有合格版本，被擋的兄弟版本不另觸發限制句。每筆被擋紀錄只歸入表上第一個符合的不合格列：未完成／診斷／unusable → 來源日不能確認 → 無完整盤後證據；例如 pending 且來源日無效只歸第一類。同日無合格版本但多筆分屬不同類時，各類限制句仍按表列順序各一次；多日期同類也不重複。只說組合層級限制，不洩漏被排除紀錄的個股內容。來源日不符的紀錄不參與去重，避免覆蓋同日已確認來源；這是 R1／R2 的 admission，不是改統計公式。

#### 9.3 可評分、無法評分與既有公式

- 合格紀錄有逐項 `eventAssessments` 可判定 true／false 時，沿用 `resolveAccountabilityHit`，rate＝`Math.round(命中數 / 可評分項數 * 100)`；沒有可判定項才用既有 `parseHitRate(report.hitRate)` 摘要 fallback（fraction／百分比／numeric 的解析及比例規則全部沿用）。不重定公式，不換成看板 5 個紀錄日摘要。
- rate 非 null 是**可評分**，逐筆百分比顯示 `Math.round(rate)%`（有效 `0%` 亦可評分）；rate 為 null 則保留該筆並逐字標 **「無法評分」**，不補 0、不納平均。逐項來源以文字提供命中數／可評分項數；摘要必標 **「摘要紀錄，無逐項核對」**，不虛構逐項數。日期、狀態與來源不得只放 hover／`title`。
- 同屏標「共 N 筆，可評分 S 筆」：N＝所選最多 30 筆合格盤後紀錄，含 null；S＝其中 rate 非 null 的筆數。圖表／清單共用同一份 scope 綁定投影，不能把被擋的 rate 傳入圖表。平均沿用 `DailyHitRateChart`：對這 S 筆**原始 rate**等權平均後 `Math.round`，不是對顯示整數再平均；S=0 顯示「—」。例如摘要 `2/3` 的原始 rate 保留解析精度，逐筆顯示 67%，平均仍吃原值。

#### 9.4 歷史區塊自己的 R1–R6

| 規則              | 可驗的顯示契約                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1 退回完整交易日 | 缺今天、週末／假日／盤前或產製未完成時，沿共用 resolver／walk-back 往回找最近合格完整盤後來源，繼續展示歷史，不抓 today-exact 後清空；資格篩選只在 9.2 的現有 30 筆 normalized entries 上游窗內做，不額外讀窗外紀錄。窗內全被擋時用下方「讀取成功、原始非零但全被資格擋下」的逐字文案。                                                                                                                                                                                                                                                                                                      |
| R2 完整盤後資料   | 依 9.2 資格表，只發布完整盤後數值；完整紀錄也可以無法評分。回應須區分完整快照／部分 live／無快照，後兩者不能當本區完整數值，改採合格舊來源或顯示資格限制。                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| R3 共用截至日     | 同屏用 **`<AsOfLabel>`** 標 `截至 M/D`；`resolvedTradingDay`＝所選紀錄的最大完整來源日（不是輸入第一筆），包括合格但無法評分的紀錄。不借 hero／當日日報／看板近期命中的日期。無合格來源則沒有可標的截至日，不捏造今天。                                                                                                                                                                                                                                                                                                                                                                      |
| R4 零歷史才空狀態 | 僅目前組合歷史讀取成功且確認**原始歷史真正為零**時印「此組合尚無歷史命中率紀錄」。缺今天、全 null、被遮罩、全被擋、讀取中／失敗／資格未知都不等於零歷史；讀取失敗只保留已確認完整資格的同組合歷史並明示限制。**禁止「資料更新中」**或自動補齊承諾。                                                                                                                                                                                                                                                                                                                                          |
| R5 單一日曆權威   | 沿用 `resolveLastTradingDayKey`（`src/lib/market.js`）與 `readLatestAvailableSnapshot`（`api/_lib/snapshot-walkback.js`）；日曆或 snapshot 存在本身不是完整證據，read adapter 仍須依 9.2 核資格。禁止自行 `new Date()`／`todayStorageDate()` 作展示日或另造假日日曆。                                                                                                                                                                                                                                                                                                                        |
| R6 fallback 誠實  | 同一份實際 payload 帶來源日、`resolvedTradingDay`、`serverToday` 、`isFallback = isMarketDateFallback(resolvedTradingDay, serverToday)` 與 `fallbackLag = computeTradingDayLag(resolvedTradingDay, serverToday)`，兩者一併傳入 `<AsOfLabel>`；`serverToday` 是既有 server 的台北日曆日期，不以 client 今日補值。假日自然回最近完整交易日，不因此誤標延遲；交易日退回則沿共用 suffix 標示，落後 3 個交易日的 oracle 為「截至 M/D · 資料停在 3 個交易日前」，不得誤標「停在前一交易日」。讀取失敗保留舊資料時 `<AsOfLabel updateAvailability="temporarily-unavailable">`，不假裝本次讀取成功。 |

非零／未確認狀態提供正向文字 oracle（不只驗「沒有禁詞」）：

| 狀態                             | 逐字文案與資料呈現                                                                                         |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 讀取中、尚無已確認資料           | 「歷史命中率讀取中」；不是零歷史，不造數字或截至日。                                                       |
| 讀取中、已有合格同組合快取       | 「歷史命中率讀取中」；保留舊紀錄與真截至日，不宣稱已取得新資料。                                           |
| 讀取失敗、有合格同組合快取       | 「歷史命中率讀取失敗，顯示已確認的歷史紀錄」；保留舊紀錄與真截至日，AsOfLabel 加既有「暫時無法更新」。     |
| 讀取失敗、無合格同組合快取       | 「歷史命中率讀取失敗，無可確認的歷史紀錄」；不顯示零歷史成功句或假數字，AsOfLabel 只顯示「暫時無法更新」。 |
| 讀取成功、原始非零但全被資格擋下 | 「歷史紀錄存在，但無可確認的完整盤後紀錄」＋9.2 對應限制句；不是零歷史、不造截至日。                       |
| 有合格紀錄但全部無法評分         | 保留所有所選紀錄，逐筆「無法評分」、平均「—」，有真截至日；不顯示零歷史。                                  |

walk-back 的 window-exhausted／invalid-request／read-error／invalid-snapshot 都不能單憑該結果推論原始歷史為零；依讀取／資格限制分支呈現，不把錯誤當成功空集合。

#### 9.5 圖表邊界、跨 LOCK 對齊與後續驗收

- SPEC §8 第 5 項的「只有水平 bar」保留於主視覺／持倉表現；**唯一例外**是本契約展開區內沿用 `DailyHitRateChart` 的命中率柱圖，與可讀逐筆清單並列。後續 UI 把 `DailyReadyMetaDisclosure` 與 `DailyReportEvidenceSections` 既有柱圖合併到本區，保留各自其他內容／archive timeline，**全頁只剩本區一張命中率圖**，30 筆歷史區的摘要與柱圖共用 9.3 同一平均，不並留舊區另一套 30 筆平均。元件標題及註腳的「30 天／天有資料」一併改為本契約標題與「筆」；不在其他區加 sparkline／donut。
- 承接 DASHBOARD LOCK 契約 6「完整日序與評分口徑由可達的命中率詳情入口承接」：本區提供最多 30 筆完整所選日序與口徑，看板保留其最近最多 5 個去重紀錄日及 own `<AsOfLabel>`，不冒充相同期間。waiting hero 既有「5 日命中率」照 SPEC §4.1 保留，資料來源不改；hero 明標「5 日命中率」，本區明標「最多 30 筆」，不冒充同一期間或同一資格口徑，也不納入上述舊 30 筆平均的合併範圍。兩邊口徑若要統一，另開 issue。NAV LOCK 契約 11 將本按鈕留待獨立窄處置，本契約即 #1631 的獨立處置，不變更「查看補齊細節」到持倉的責任。
- 待實作 selector：`daily-hit-history-toggle`、`daily-hit-history-section`、`daily-hit-history-row`、`daily-hit-history-empty`；圖表 selector `daily-hit-rate-chart` 限定於 section 內且全頁恰一張（有合格紀錄時），無合格來源不畫假圖。區塊標題可聚焦，`aria-controls` 指向常駐 id。
- 後續 `tests/design-fidelity/daily.test.jsx` 從真 shell／composer 驗五種 variant（含 insider ready 的 legacy）點擊仍留 `daily`、展開聚焦、鍵盤／再次收合；不能只 mock `onViewHistory`／`setTab`。兩個 persona 各驗相同組合層級資料、既有遮罩、原始歷史非零但 archive 被遮成空、切組合與晚到回應。
- 獨立 fixture／oracle 分層：**純 composer fixture** 可直接餵 31+ 合格紀錄及「前 30 筆不合格、第 31 筆完整」，只證明先篩資格、再去重／取最多 30 筆的順序，不宣稱真上游保留或可取第 31 筆。**真上游歷史窗 oracle** 必經現有 normalization／30 筆保留入口；第 31 筆完整但不在窗內、窗內全部被擋時，預期「歷史紀錄存在，但無可確認的完整盤後紀錄」＋對應限制句，不得跨窗找回或當零歷史。其餘覆蓋：同日多版本（tier 優先於 stage；同日已有合格版本不出兄弟版本限制句）、同日全不合格的多分類各一次、pending 且來源日無效只出未完成類、無去重日期各筆分類、t0／t1／legacy／缺 stage 各自含與不含 DATA_ONLY 的組合標籤、日期間隔／跨年、有效 0%、逐項優先／摘要 fraction／null 混合／全 null、9.2 資格表每列、日期欄位衝突／只有 createdAt、非日期排序時最大來源日、缺今日／週末假日、讀取中與失敗各有／無快取、walk-back 非成功各態、原始確認零歷史。斷言所選日期、筆數、計數／平均／來源、逐字狀態與 AsOfLabel／fallbackLag（含落後 3 個交易日）、waiting hero 5 日與歷史最多 30 筆期間各自標示；expected 不從 production actual 生成。
- 375px／桌面驗文字與截至日可見且無水平溢出；柱圖只在展開區。反證至少讓跳籌碼、ready gate、null 當 0、取消去重／30 筆上限、先截 30 筆才核資格、借 hero 日期、缺今日就空或把 insider 遮罩空當零歷史各有測試轉紅。本 docs PR 不以現有 fidelity 綠燈宣稱 UI 已實作。

---

### 契約 10 · 只說現況，不承諾（#1124 · 目標契約）

**Authority**：`docs/decisions/2026-06-14-post-close-data-freshness-contract.md` R4；`docs/decisions/2026-08-29-redesign-owner-decisions.md`「卡片小字」（缺資料分支不得暗示資料等一下會來）；`docs/decisions/2026-10-15-missing-data-sink-ratchet-boundaries.md` §2.1 約束 4、§2.3（逐頁先 LOCK）。第一支（#1821）只改文件；第二支照 10.4 換字、接退役句清單 gate，逐字斷言在 `tests/design-fidelity/daily.test.jsx`「DAILY LOCK 10」。

**Supersede**：本契約 10.4 取代 `panes.jsx` 與 `DAILY-PAGE-SPEC.md` 裡被替換的句子（SPEC §1「主軸訊息」欄、§2「等收盤資料」、§3 WAITING 主標、§4.1 倒數標題、§4.2 標題、§4.3 標題與「明早 AI 將展開」、§4.4「把今天的成交補登好…」與「看完整昨日分析」、§5.3 的結果句、§5.4 標題、§5.5「待開始」與「8 分鐘，由你決定何時開始」、§6.4「明早 08:30 再見」；panes.jsx 的同句）。版面、元件、按鈕、倒數卡與 SPEC 其他內容不變。

#### 10.1 適用範圍

收盤分析頁 router 的五種 variant（`waiting`／`partial-gate`／`partial`／`ready`／`legacy`）上，由程式寫死或拼出來的所有文字：

- 看得到的字：JSX 文字、按鈕、`title`、disabled 鈕的字、複製到剪貼簿的摘要。
- 報讀的字：`daily-live-region`、`role=status`／`role=alert`、`aria-label`。
- 從 `src/lib`、`src/hooks` 經 props 進來的字也算，不因為字寫在別的檔就免除。

不適用：

- AI 產生的內文、事件與新聞標題、使用者輸入、資料集名稱。
- **預覽畫面**：三顆切換鈕（`demoStateOverride`，本人 2026-05-08 要求正式站也要看得到）強制切換時，畫面描述的是被預覽的狀態，不是真實狀態。N1、N7 的真值要求不適用，預覽截圖也不能當驗收證據；N2 仍適用。切換鈕的「先別動／半套／齊了」是狀態名稱（代號 WAITING／PARTIAL／READY 的中文），不是狀態句，不改。
- **資料欄位名**：「今日損益」「今日走勢」「本週命中」這類標籤說的是欄位，不是資料到了沒；欄位日期歸 R3，不在本契約。
- 列印頁是另一個頁面，見附表第 5 節。

#### 10.2 條款

每一句只能是下面三種之一；附表逐句標好。

| 標記       | 意思                                       | 能不能留                       |
| ---------- | ------------------------------------------ | ------------------------------ |
| 現況       | 此刻的狀態，或已經發生的事，程式手上有證據 | 可以；沒有證據的要改           |
| 使用者動作 | 說這個鈕會做什麼、使用者可以做什麼         | 可以；不得保證做完資料就會齊   |
| 承諾       | 說之後會有資料、分析、報告，或叫人等       | 一律改掉，沒有「先留著」的選項 |

- **N1 只寫有證據的現況**：句子要在那一支程式的每一個可達狀態都為真。`waiting`／`partial` 是由報告內容判定，不看時鐘，所以不得寫「還沒收盤」「盤中」「昨天」「剛剛抓齊」「已收齊」；`partial` 的定義是「不是 FULL 且 t1 已確認」，FULL 的 t0 日報也在裡面，所以不得寫「沒有完整結論」。
- **N2 禁止承諾**：不得寫資料、分析或報告會在某個時間或某件事之後出現、補上、更新、展開、驗證或寫入；不得叫人等（等明早、等一下、請稍候、稍後再幫你、還在補、待補）；不得說系統會自動處理、自動重試或背景重試。註：`待驗證`、`待確認` 是驗證狀態的名稱，不帶時間也不帶自動，可以留（`待補`、`待更新` 說的是資料會來，不行）；請求失敗後的「請稍後再試」主詞是使用者，可以留。
- **N3 進行中要有 live 訊號**：「…中」只能綁當下的旗標（`analyzing`、`autoConfirmState.status === 'checking'`、`benchmarkPending`、`pdfExportStatus`）。存進日報的 trace 狀態是當時的快照，不算。拿不到旗標就寫現況。進行中的句子不附完成時間或預估秒數。
- **N4 排程不當結果**：timer 只證明會嘗試。本頁目前沒有任何一句需要寫排程；將來要寫，只能走 `missingDataSchedule` 的受管身分，只說下次檢查。
- **N5 不冒充零歷史**：`waiting` 的字只說「目前沒有可顯示的最新收盤分析」，不得讀成從來沒有報告；示範乙遮罩後的空陣列、讀取中、讀取失敗都走同一支，只能寫「沒有可顯示的…」（契約 9.1）。有封存時，「之前的報告」（現行字「之前完整報告」）入口照舊要在（R1／R4）。本契約不改資料退回邏輯。
- **N6 同一狀態同一句**：說「報告到了沒、是不是完整確認版、有沒有 AI 結論」的句子，只用 10.3 的 label 或 body（句尾句號與可接的後半句照 10.4）；單格、單鈕的字照 10.4。兩處以外不得另造說法，也不用 R4 點名的「資料更新中」「尚未產出」「資料未齊」。
- **N7 報讀與畫面同義**：報讀句和看得到的句子說同一個狀態，不得畫面寫現況、報讀寫承諾。

#### 10.3 狀態詞

`src/lib/missingDataCopy.js` 現有 `unavailable`、`incomplete` 兩個 token，字不變。本頁另外需要五個狀態：

| id              | label            | body                                | 什麼時候可以用                                                                           |
| --------------- | ---------------- | ----------------------------------- | ---------------------------------------------------------------------------------------- |
| `unavailable`   | 目前沒有可用資料 | 現有資料不足以支持完整結論。        | 該格確定沒有任何可用值（現有）                                                           |
| `incomplete`    | 目前資料不完整   | 目前僅有部分資料，請留意資料日期。  | 該段確定只有部分值（現有）                                                               |
| `not-received`  | 尚未收到         | 目前沒有可顯示的最新收盤分析。      | 沒有可顯示的報告，或 composer 狀態是 `waiting`                                           |
| `analyzing`     | 分析中           | AI 正在整理收盤資料，目前沒有結論。 | `analyzing === true` 且 AI 內文為空；不得由「缺資料」推得                                |
| `no-conclusion` | 沒有 AI 結論     | 收盤分析目前沒有 AI 結論。          | 有報告、composer 狀態不是 `waiting`、AI 內文為空、`analyzing` 不為真                     |
| `no-stock-call` | 沒有個股 AI 判定 | 沒有可顯示的個股 AI 判定            | label 用在單列或 `validCount` 為 0；body 用在整段沒有可顯示的列。與總體 AI 內文無關      |
| `not-final`     | 不是完整確認版   | 這份不是完整的資料確認版。          | 沒有強制預覽時 router 狀態是 `partial`／`partial-gate`，也就是「不是 FULL 且 t1 已確認」 |

- **不收「尚未開始」**：brief 舉它當例子，但前端沒有任何旗標能證明伺服器還沒開始跑（14:30 的排程在伺服器上），讀取中、讀取失敗也會落到同一支。所以改用「尚未收到」，主詞是本頁。將來有伺服器執行旗標，才能另立契約收「尚未開始」。
- 報讀（`daily-live-region`）一次只說一個，先後是：畫面有印 `role=alert` 的錯誤卡（`DailyAnalysisErrorCard`）就靜音 → `analyzing` → composer 狀態是 `waiting` 就說 `not-received` → 有 AI 內文（「已有收盤分析：{日期}。」）→ 有預覽事件 → `no-conclusion` → 沒有報告也說 `not-received`。
- **報讀與畫面要看同一份報告**：現行 live region 讀原始 `dailyReport` prop，畫面讀 `visibleRitualReport`（可能是歷史退回的那份，或使用者選的封存），錯誤卡讀 `dailyAnalysisErrorReport`。三者不同時，換了字仍然會假。第二支要把 `buildDailyLiveRegionMessage` 的報告、預覽事件改餵畫面實際顯示的那一份（畫面沒印預覽事件就不說），靜音條件改看畫面有沒有印 `role=alert` 的錯誤卡：`waiting` 不印錯誤卡；授權、額度、逾時、輸入安全四種錯誤印的是準確性閘門卡，沒有 alert，這兩種都不靜音。
- 畫面標題由 router 狀態決定（`not-received` 或 `not-final`）；`no-conclusion` 與 `not-final` 可以同時成立、並存，不互斥。
- **第二支不接 `missingDataCopy.js`（建議）**：直接照 10.4 換字。理由：`scripts/check-missing-data-sinks.mjs` 的 `checkPolicy` 把這個檔與 `scripts/lib/missing-data-*.mjs` 列為受保護原文，一改就是 `POLICY_REVIEW_REQUIRED`，而「已審的遷移」路徑屬 PR-1b；`scripts/lib/missing-data-schedule-sources.mjs` 也把 token 集合固定成兩個。上表先把 id、字、使用條件定死，PR-1b 照表加 token，字不得再改。
- **若第二支仍決定要接**，同一個 PR 必須一起做：
  1. `config/unreachable-src-modules.json` 的 `src/lib/missingDataCopy.js` 那筆（基準版 145-150 行，`reason: runtime-import`）整筆刪掉。`src` 一旦 import 它，Vite 就會解析到，`check:unreachable-src-modules` 會報 `STALE … now reachable`；不能改成別的 reason 留著。
  2. `scripts/lib/missing-data-schedule-sources.mjs` 的 `expected` 與 `tests/lib/missingDataCopy.test.js` 照上表逐字更新，並有獨立 review（該檔自己要求「independent registry contract review」）。
  3. `config/raw-number-ratchet-baseline.json` 對該檔記了 `sourceHash`，照該 gate 的既有流程處理，不手改數字。
  4. 不改 `missingDataSchedule`、不接 strict gate。

#### 10.4 逐句替換表

附表共 866 句：承諾 85、現況 578、使用者動作 100、不顯示 103。要改 152 句（承諾 85、現況不可證或會讀成承諾 64、使用者動作 3），全部列在下面；其餘處置是「留」，逐句見附表第 3 節與 10.5。

`{…}` 是執行期帶入的值，`${…}` 是原句裡的同一種值。新句逐字生效，標點也算。理由寫「現行到不了」的列仍要換，免得日後接回；到不了而且字面沒有承諾的列，附表標「不適用」。

##### 10.4.1 waiting（`DailyWaitingState`）

| 編號       | 檔案                    | 舊句                                                                                                    | 新句                           | 標記       | 理由                                                                                                                                                                                                |
| ---------- | ----------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------ | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D342       | `DailyWaitingState.jsx` | 下次儀式 · 倒數                                                                                         | 距離下列時間 · 倒數            | 承諾       | 倒數終點是下一個交易日的 22:35（2026-12-26 前是下一個 08:30，週五會數到週六）；只陳述時鐘，不說到時會有報告。                                                                                       |
| D349       | `DailyWaitingState.jsx` | 等明早 08:30。                                                                                          | 目前沒有可顯示的最新收盤分析。 | 承諾       | 叫人等到某時；產製排程是交易日 14:30（`jcv-generate-daily-analysis.timer`），08:30 是晨報，時間也不對。讀取中、讀取失敗、報告執行中或不可用都走這支；主詞限「最新」，因為下面可能列得出之前的報告。 |
| D350       | `DailyWaitingState.jsx` | 今天還沒收盤，現在做沒意義。明早 08:30 後再回來。                                                       | 現有資料不足以顯示判斷。       | 承諾       | 承諾明早有結果；waiting 由報告可用性決定，不看時鐘，收盤後與假日也會出現，「今天還沒收盤」不可證。                                                                                                  |
| D351       | `DailyWaitingState.jsx` | 等收盤資料                                                                                              | 收盤資料                       | 承諾       | 「等」改成步驟名。                                                                                                                                                                                  |
| D352       | `DailyWaitingState.jsx` | 14:30 後抓齊                                                                                            | 尚未收到可用資料               | 承諾       | 排程只證明會嘗試，不證明抓齊。                                                                                                                                                                      |
| D354       | `DailyWaitingState.jsx` | 明早 08:30                                                                                              | 尚未收到可用結果               | 承諾       | AI 拆解步驟的時間承諾。                                                                                                                                                                             |
| D355       | `DailyWaitingState.jsx` | 昨天的判斷，                                                                                            | 判斷對照：                     | 現況       | 列的來源可能是歷史報告，也可能是這份報告自己的待驗證列；不指定是哪一天。                                                                                                                            |
| D356       | `DailyWaitingState.jsx` | 。今天明早再驗。                                                                                        | 。                             | 承諾       | 刪時間承諾。                                                                                                                                                                                        |
| D357       | `DailyWaitingState.jsx` | 尚無昨日紀錄。明早再開始累積。                                                                          | 沒有可顯示的判斷對照。         | 承諾       | 刪承諾；示範乙遮罩後也走這支，不能說成零歷史（契約 9.1）。                                                                                                                                          |
| D358       | `DailyWaitingState.jsx` | 盤還沒收，分析現在做沒意義。但你可以先看昨天 AI 對不對，再看今天盤中發生了什麼。等明早 08:30 再做判斷。 | 可以先看下方列出的內容。       | 承諾       | 刪時間承諾；「盤還沒收」「盤中」「昨天」都不可證，也不保證下方一定有判斷列。                                                                                                                        |
| D359       | `DailyWaitingState.jsx` | 盤還沒收，分析現在做沒意義。等明早 08:30 後，第一份判斷會從今天開始留下課責紀錄。                       | 沒有可顯示的課責紀錄。         | 承諾       | 同上；示範乙遮罩後也走這支，不能說成零歷史（契約 9.1）。                                                                                                                                            |
| D362       | `DailyWaitingState.jsx` | 昨天 AI 判斷 · 今日盤中驗證 · ${…}                                                                      | 判斷對照 · {命中}              | 現況       | 「昨天」「盤中」不可證。                                                                                                                                                                            |
| D363       | `DailyWaitingState.jsx` | 明早確認後寫入課責                                                                                      | 對照用，不是最終課責           | 承諾       | 改成此刻這一區的性質。                                                                                                                                                                              |
| D364       | `DailyWaitingState.jsx` | 昨天 AI 判斷今日盤中驗證                                                                                | 判斷對照                       | 現況       | `aria-label`，與標題同字。                                                                                                                                                                          |
| D365       | `DailyWaitingState.jsx` | 尚無昨日紀錄                                                                                            | 沒有可顯示的判斷對照           | 現況       | 示範乙遮罩後也走這支，不能說成零歷史（契約 9.1）。                                                                                                                                                  |
| D366       | `DailyWaitingState.jsx` | 今天盤中 · 3 件值得明早看的事                                                                           | 值得留意的事                   | 承諾       | 「明早看」預設明早會展開；「盤中」與件數 3 不可證。                                                                                                                                                 |
| D367       | `DailyWaitingState.jsx` | 明早 AI 將展開                                                                                          | 僅預覽                         | 承諾       | 直接承諾 AI 產出；沿用既有 `TEASER_PREVIEW_LABEL`。                                                                                                                                                 |
| D373、D374 | `DailyWaitingState.jsx` | 之前完整報告                                                                                            | 之前的報告                     | 現況       | 封存門檻是「不是不可用」，含快版與只有資料的報告，不一定完整；`aria-label` 同字。                                                                                                                   |
| D375       | `DailyWaitingState.jsx` | 今天還在等。先看之前的完整報告。                                                                        | 可以先看之前的報告。           | 承諾       | 「還在等」會讀成快來了；「完整」不可證；保留 R1 退回入口。                                                                                                                                          |
| D377       | `DailyWaitingState.jsx` | 把今天的成交補登好，明早 AI 一次拆解                                                                    | 可以先把今天的成交補登好       | 承諾       | 刪 AI 產出承諾，保留使用者動作。                                                                                                                                                                    |
| D378       | `DailyWaitingState.jsx` | 看完整昨日分析                                                                                          | 看之前的分析                   | 使用者動作 | 不一定是昨天，也不一定完整。按鈕本身的問題見 10.8。                                                                                                                                                 |
| D379       | `DailyWaitingState.jsx` | 還沒有昨天的報告，明早跑完就能看到。                                                                    | 沒有可顯示的之前報告。         | 承諾       | 刪結果承諾（role=status，報讀同句）；示範乙遮罩後也走這支，不能說成零歷史（契約 9.1）。                                                                                                             |

##### 10.4.2 partial／partial-gate（`DailyPartialState`）

| 編號 | 檔案                    | 舊句                                                                      | 新句                                                    | 標記 | 理由                                                                                                                          |
| ---- | ----------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------- |
| D085 | `DailyPartialState.jsx` | AI 不藏錯。本週還在累積判斷紀錄，等湊滿一輪會把錯的那幾條原樣保留下來。   | AI 不藏錯。這裡沒有可引用的誤判紀錄。                   | 承諾 | fallback 條件就是沒有可引用的誤判列；示範乙遮罩後也走這支，不能說成零歷史（契約 9.1）。                                       |
| D089 | `DailyPartialState.jsx` | ${…}，但今天它${…} — 這條會被記入下週的進化提案。                         | {判斷}，結果是{結果} — 判定為誤判。                     | 承諾 | `hit === false` 可證；那一列不一定是今天的；「會被記入」不可證。                                                              |
| D090 | `DailyPartialState.jsx` | ${…}，這條會被記入下週的進化提案。                                        | {判斷}，判定為誤判。                                    | 承諾 | 同上。                                                                                                                        |
| D094 | `DailyPartialState.jsx` | ✗ 失敗 (背景重試)                                                         | ✗ 失敗                                                  | 承諾 | `fallbackBrain.status = failed` 只證明失敗；`useDailyAnalysisWorkflow` 失敗後只記診斷，沒有背景重試。                         |
| D095 | `DailyPartialState.jsx` | • 處理中                                                                  | • 當時處理中                                            | 現況 | trace 是存進日報的快照，不是當下的旗標。                                                                                      |
| D096 | `DailyPartialState.jsx` | • 等待中                                                                  | • 當時排隊中                                            | 現況 | 同上。                                                                                                                        |
| D106 | `DailyPartialState.jsx` | 已產出                                                                    | 有內容                                                  | 現況 | 同上，時間欄空白時的代替字。                                                                                                  |
| D122 | `DailyPartialState.jsx` | 此功能由系統自動處理                                                      | 目前不能從本頁手動啟動分析                              | 承諾 | 「自動處理」暗示會有結果；`runDisabledReason = system-managed` 只證明本頁現在不能手動啟動。現行到不了，仍要換，免得日後接回。 |
| D123 | `DailyPartialState.jsx` | 自動確認中…                                                               | 尚未確認                                                | 現況 | 預設值不綁 live 訊號（見 10.2 N3）。現行到不了，仍要換，免得日後接回。                                                        |
| D124 | `DailyPartialState.jsx` | 資料確認版完成後可輸出 PDF。                                              | 最新一份報告只有資料確認版可輸出 PDF，且須有 AI 內容。  | 現況 | 不預設確認版會完成；過往日報不受 stage 限制，t1 的 DATA_ONLY 也不能輸出，所以寫必要條件。                                     |
| D125 | `DailyPartialState.jsx` | 今日資料剛剛抓齊，${…}。                                                  | 這份不是完整的資料確認版；{手動啟動狀態}。              | 現況 | partial 的定義是「不是 FULL 且 t1 已確認」，「抓齊」不可證。現行到不了，仍要換，免得日後接回。                                |
| D126 | `DailyPartialState.jsx` | 今日資料已收齊，但準確性閘門尚未通過。先處理下方重試或稍後再看。          | 準確性閘門未通過，原因見下方說明。                      | 現況 | 「已收齊」不可證；沒有手動權限時下方沒有重試鈕。                                                                              |
| D127 | `DailyPartialState.jsx` | 今日資料剛剛抓齊，AI 正自動展開分析，約 8 分鐘。                          | 這份不是完整的資料確認版，狀態見下方。                  | 承諾 | 這支在 `checking` 時出現，只是在檢查；刪完成時間。                                                                            |
| D128 | `DailyPartialState.jsx` | 今日資料剛剛抓齊，但 AI 還沒分析。點下面按鈕開始，約 8 分鐘。             | 這份不是完整的資料確認版。可按下方按鈕開始 AI 分析。    | 現況 | FULL 的 t0 日報也走這支，AI 可能已分析過。                                                                                    |
| D129 | `DailyPartialState.jsx` | 資料已收齊。                                                              | 不是完整確認版。                                        | 現況 | partial 的定義是「不是 FULL 且 t1 已確認」。                                                                                  |
| D130 | `DailyPartialState.jsx` | 日報已產出                                                                | 已有報告內容                                            | 現況 | 報告可能還在執行中，只要有漲跌列就會走 partial。                                                                              |
| D132 | `DailyPartialState.jsx` | 自動進行中                                                                | 狀態見下方                                              | 現況 | partial-gate 也走這支，當時沒有東西在跑。                                                                                     |
| D133 | `DailyPartialState.jsx` | 待你開始                                                                  | 可手動開始                                              | 現況 | 非主帳號組合有計時器會自動重跑，不是只等使用者。                                                                              |
| D135 | `DailyPartialState.jsx` | 今天                                                                      | 目前                                                    | 現況 | 封存或假日退回時不是今天。                                                                                                    |
| D140 | `DailyPartialState.jsx` | ${…}。今天還沒抓到值得看的事。                                            | {手動啟動狀態}。目前沒有列出值得看的事。                | 現況 | 「還沒抓到」會讀成還在抓。現行到不了，仍要換，免得日後接回。                                                                  |
| D141 | `DailyPartialState.jsx` | AI 正在自動拉資料 — 因為這是儀式，不是通知。先看看今天值不值得花 8 分鐘。 | 這份不是完整的資料確認版。先看看今天值不值得花 8 分鐘。 | 現況 | 閘門擋住時 AI 沒有在拉資料。                                                                                                  |
| D142 | `DailyPartialState.jsx` | 今天還沒抓到值得看的事，AI 已在背景自動準備一輪。                         | 目前沒有列出值得看的事。                                | 承諾 | 承諾背景會準備好。                                                                                                            |
| D143 | `DailyPartialState.jsx` | AI 不會自己跑 — 因為這是儀式，不是通知。先看看今天值不值得花 8 分鐘。     | 先看看今天值不值得花 8 分鐘。                           | 現況 | 非主帳號組合有計時器、面板掛載也會自動觸發，「不會自己跑」不成立。                                                            |
| D144 | `DailyPartialState.jsx` | 今天還沒抓到值得看的事，AI 稍後再幫你掃一輪。                             | 目前沒有列出值得看的事。                                | 承諾 | 承諾稍後會掃；沒有對應排程。                                                                                                  |
| D145 | `DailyPartialState.jsx` | AI 已在自動確認最新資料 — 約 8 分鐘                                       | 這份不是完整的資料確認版。                              | 承諾 | 附完成時間；閘門擋住時沒有在確認。                                                                                            |
| D146 | `DailyPartialState.jsx` | AI 不會自己跑 — 因為這是儀式。                                            | 可以從這裡手動開始 AI 分析。                            | 現況 | 同「不會自己跑」。                                                                                                            |
| D154 | `DailyPartialState.jsx` | 尚無本週課責紀錄                                                          | 沒有可顯示的本週課責紀錄                                | 現況 | 示範乙遮罩後也走這支，不能說成零歷史（契約 9.1）。                                                                            |
| D155 | `DailyPartialState.jsx` | 今天 AI 預備分析 · 5 件事                                                 | AI 預備分析                                             | 現況 | 件數寫死，實際 0 到 5 張卡。                                                                                                  |
| D156 | `DailyPartialState.jsx` | 尚未產生預備分析                                                          | 沒有可顯示的預備分析                                    | 現況 | 避開 R4 禁用的「尚未產出」；示範乙遮罩後也走這支，不能說成零歷史（契約 9.1）。                                                |
| D158 | `DailyPartialState.jsx` | 今日儀式 · 系統處理中                                                     | 今日儀式 · 目前不能手動啟動                             | 承諾 | 沒有 live 訊號的「處理中」。現行到不了，仍要換，免得日後接回。                                                                |
| D159 | `DailyPartialState.jsx` | 今日儀式 · 自動進行中                                                     | 今日儀式 · 尚未完成                                     | 現況 | partial-gate 時沒有東西在跑。                                                                                                 |
| D160 | `DailyPartialState.jsx` | 今日儀式 · 待開始                                                         | 今日儀式 · 可手動開始                                   | 現況 | 同「待你開始」。                                                                                                              |
| D161 | `DailyPartialState.jsx` | 系統正在自動拉取最新資料並產出分析，等一下就好                            | 這份不是完整的資料確認版。                              | 承諾 | brief 點名句；閘門擋住時甚至沒有在產出。                                                                                      |
| D162 | `DailyPartialState.jsx` | 8 分鐘，由你決定何時開始                                                  | 可以從這裡手動開始 AI 分析                              | 現況 | 「由你決定何時開始」否定了自動觸發，不成立。                                                                                  |

##### 10.4.3 ready（`DailyReadyState`、匯出鈕、週報卡）

| 編號 | 檔案                            | 舊句                                                                                         | 新句                                                           | 標記       | 理由                                                                                                        |
| ---- | ------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------- |
| D176 | `DailyReadyState.jsx`           | ✗ 失敗 (背景重試)                                                                            | ✗ 失敗                                                         | 承諾       | 同 partial。                                                                                                |
| D177 | `DailyReadyState.jsx`           | • 處理中                                                                                     | • 當時處理中                                                   | 現況       | 同 partial。                                                                                                |
| D178 | `DailyReadyState.jsx`           | • 等待中                                                                                     | • 當時排隊中                                                   | 現況       | 同 partial。                                                                                                |
| D190 | `DailyReadyState.jsx`           | 持倉資料尚未更新                                                                             | 沒有可顯示的持倉表現                                           | 現況       | 列數為零只證明沒有列，不證明「尚未更新」。                                                                  |
| D193 | `DailyReadyState.jsx`           | 等資料確認版才能輸出 PDF                                                                     | 最新一份報告只有資料確認版可輸出 PDF，且須有 AI 內容           | 承諾       | 叫人等；改成必要條件。現行到不了，仍要換，免得日後接回。                                                    |
| D198 | `DailyReadyState.jsx`           | 輸出今日 PDF（等資料確認版）                                                                 | 輸出今日 PDF（限資料確認版）                                   | 承諾       | 同上。現行到不了，仍要換，免得日後接回。                                                                    |
| D217 | `DailyReadyState.jsx`           | AI 還沒給結論 · 等資料齊全會自動補上                                                         | 沒有可顯示的個股 AI 判定                                       | 承諾       | brief 點名句；可接受的個股 AI 列為零（例如舊封存的股票已不在持倉），AI 當時可能有判定，總體結論也可能已有。 |
| D219 | `DailyReadyState.jsx`           | 帶一份今日報告走，明早 08:30 再見。                                                          | 帶一份今日報告走。                                             | 承諾       | 刪時間承諾；supersede SPEC §6.4 與 panes.jsx 1098。                                                         |
| D565 | `WeeklyExportNarrativeCard.jsx` | 從上方複製週報素材時，會一併附上「本週敘事」；若組合處於合規壓縮模式，也會自動補上合規備註。 | 複製週報素材時一併附上「本週敘事」；合規壓縮模式另附合規備註。 | 使用者動作 | 本來就是動作說明；改寫後不再撞 gate 句型，可退掉豁免。                                                      |

##### 10.4.4 legacy 殼、狀態列與 hero

| 編號 | 檔案                         | 舊句                                                          | 新句                                                 | 標記 | 理由                                                                               |
| ---- | ---------------------------- | ------------------------------------------------------------- | ---------------------------------------------------- | ---- | ---------------------------------------------------------------------------------- |
| D275 | `DailyReportStateRouter.jsx` | 等資料確認版才能輸出 PDF                                      | 最新一份報告只有資料確認版可輸出 PDF，且須有 AI 內容 | 承諾 | 隱藏的 disabled 鈕，同 ready。                                                     |
| D276 | `DailyReportStateRouter.jsx` | 輸出今日 PDF（等資料確認版）                                  | 輸出今日 PDF（限資料確認版）                         | 承諾 | 同上。                                                                             |
| D278 | `DailyReportStateRouter.jsx` | 準確性閘門待確認                                              | 準確性閘門未通過                                     | 現況 | 與同屏 lead 一致；這句會報讀。                                                     |
| D281 | `DailyReportStateRouter.jsx` | 自動確認中…                                                   | 尚未確認                                             | 現況 | `else` 分支不綁 live 訊號；同 partial 的預設值。現行到不了，仍要換，免得日後接回。 |
| D284 | `DailyReportStateRouter.jsx` | 等明早 08:30。                                                | 目前沒有可顯示的最新收盤分析。                       | 承諾 | legacy 標題，與 waiting 同句。現行到不了，仍要換，免得日後接回。                   |
| D285 | `DailyReportStateRouter.jsx` | 資料已收齊。                                                  | 不是完整確認版。                                     | 現況 | legacy 標題，與 partial 同句。                                                     |
| D287 | `DailyReportStateRouter.jsx` | 今天還沒收盤，現在做沒意義。明早 08:30 後再回來。             | 現有資料不足以顯示判斷。                             | 承諾 | legacy lead，與 waiting 同句。現行到不了，仍要換，免得日後接回。                   |
| D288 | `DailyReportStateRouter.jsx` | 今日資料剛剛抓齊，但 AI 還沒分析。點下面按鈕開始，約 8 分鐘。 | 這份不是完整的資料確認版。                           | 現況 | legacy 的 partial 只在 analyzing 為真時出現，下方沒有開始鈕，所以不帶動作。        |
| D063 | `DailyHero.jsx`              | 等明早                                                        | 沒有可用摘要                                         | 承諾 | waiting 標題的時間承諾。現行到不了，仍要換，免得日後接回。                         |
| D318 | `DailyV3RitualSurface.jsx`   | 資料收齊中                                                    | 檔數不明                                             | 承諾 | 缺 `stockSignalMeta` 只證明檔數不明。                                              |
| D319 | `DailyV3RitualSurface.jsx`   | 等待收盤                                                      | 收盤資料                                             | 現況 | 與 waiting 步驟 1 同字。現行到不了，仍要換，免得日後接回。                         |
| D320 | `DailyV3RitualSurface.jsx`   | 明早 08:30                                                    | 尚未收到可用資料                                     | 承諾 | 同 waiting 步驟 1。現行到不了，仍要換，免得日後接回。                              |
| D321 | `DailyV3RitualSurface.jsx`   | 產生日報                                                      | AI 拆解                                              | 現況 | 與 waiting 步驟 2 同字。現行到不了，仍要換，免得日後接回。                         |
| D322 | `DailyV3RitualSurface.jsx`   | 資料穩定後                                                    | 尚未收到可用結果                                     | 承諾 | 同 waiting 步驟 2。現行到不了，仍要換，免得日後接回。                              |
| D323 | `DailyV3RitualSurface.jsx`   | 資料收齊                                                      | 有 AI 判定的檔數                                     | 現況 | 右邊印的是 `stockSignalMeta.validCount / targetCount`。                            |
| D331 | `DailyV3RitualSurface.jsx`   | ${…} · 等收盤                                                 | {狀態} · 尚未收到                                    | 現況 | 同 state toggle。                                                                  |
| D332 | `DailyV3RitualSurface.jsx`   | ${…} · 補資料中                                               | {狀態} · 不是完整確認版                              | 承諾 | 同 state toggle。                                                                  |
| D313 | `DailyRitualStateToggle.jsx` | 等收盤                                                        | 尚未收到                                             | 現況 | demo 切換鈕，與 V3 surface 同字；waiting 不代表沒收盤。                            |
| D314 | `DailyRitualStateToggle.jsx` | 補資料中                                                      | 不是完整確認版                                       | 承諾 | 「補…中」沒有 live 訊號；supersede panes.jsx 109。                                 |

##### 10.4.5 確認、驗證與證據卡

| 編號       | 檔案                              | 舊句                                                                                                 | 新句                                                       | 標記 | 理由                                                                                       |
| ---------- | --------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------ |
| D014       | `AnalysisStageCard.jsx`           | 大戶持股待更新                                                                                       | 外資持股尚未確認                                           | 承諾 | 「待更新」暗示會更新；欄位只證明外資持股沒有 confirmed。                                   |
| D024       | `AutoConfirmCard.jsx`             | 正在檢查 FinMind 收盤後資料，若今天資料已齊全，系統會自動補跑資料確認版。                            | 正在檢查 FinMind 收盤後資料。                              | 承諾 | `checking` 只證明正在檢查。                                                                |
| D025       | `AutoConfirmCard.jsx`             | 剛檢查過，仍有 ${…} 檔還在等 FinMind 收盤後資料；稍後回到這頁會再自動重試。                          | 已檢查，仍有 {檔數} 檔尚未完成資料確認。                   | 承諾 | `pendingCodes` 是任一資料集未確認或額度降級，不等於沒有資料；頁面久開後「剛」不成立。      |
| D026       | `AutoConfirmCard.jsx`             | 剛檢查過，但收盤後資料仍未完全到齊；稍後回到這頁會再自動重試。                                       | 已檢查，尚未完成資料確認。                                 | 承諾 | 探測失敗也走這支，那是「不知道」，不是「沒到齊」。                                         |
| D027       | `AutoConfirmCard.jsx`             | 剛檢查過一次，為了避免重複打 API，這一版會先暫停自動重試。                                           | 為了避免重複打 API，這次沒有再檢查。                       | 承諾 | 「會先」預設之後會恢復。                                                                   |
| D028       | `AutoConfirmCard.jsx`             | 自動檢查 FinMind 日終資料時發生問題，稍後回到這頁會再重試。                                          | 自動檢查 FinMind 日終資料時發生問題，這次沒有完成檢查。    | 承諾 | 只留這次結果。                                                                             |
| D419       | `ReviewGateCard.jsx`              | 事件自動驗證中 · ${…}件                                                                              | 尚未驗證的事件 · {件數}件                                  | 現況 | 只有清單，沒有「正在驗證」的 live 訊號。                                                   |
| D420       | `ReviewGateCard.jsx`              | 系統會用收盤價與原本預測自動驗證事件；今日收盤分析會帶入已完成驗證的事件結論與仍在觀察中的事件清單。 | 這些事件目前沒有驗證結果；驗證方式是比對收盤價與原本預測。 | 承諾 | 改成現況＋方法。                                                                           |
| D423       | `ReviewGateCard.jsx`              | 事件驗證會自動併入${…}，這張卡只提供脈絡，不是前置步驟。                                             | 這張卡只提供脈絡，不是{動作}的前置步驟。                   | 承諾 | 刪自動併入承諾。                                                                           |
| D031       | `DailyAnalysisCtas.jsx`           | AI 分析剛剛沒有完成                                                                                  | 有一次 AI 分析沒有完成                                     | 現況 | 錯誤卡讀的是最新一份報告，畫面可能正在看另一份封存；`aiError` 會存起來，「剛剛」也不可證。 |
| D225       | `DailyReportEvidenceSections.jsx` | 基本面資料已收錄，等待完整 AI 評論補齊。                                                             | 基本面資料已收錄。                                         | 承諾 | 刪補齊承諾；AI 內文可能談到基本面，不說有沒有評論。                                        |
| D228、D232 | `DailyReportEvidenceSections.jsx` | 等待補齊                                                                                             | 報告內沒有資料                                             | 承諾 | 只說這份報告裡有什麼。                                                                     |

##### 10.4.6 報讀與進行中（aria-live、`aria-label`、`analyzeStep`）

| 編號       | 檔案                       | 舊句                                       | 新句                            | 標記 | 理由                                                                                                        |
| ---------- | -------------------------- | ------------------------------------------ | ------------------------------- | ---- | ----------------------------------------------------------------------------------------------------------- |
| D246       | `DailyReportPanel.jsx`     | 今日收盤分析已完成：${…}。                 | 已有收盤分析：{日期}。          | 現況 | t0 也會念「已完成」，與畫面「不是完整確認版」相反；退回舊交易日時「今日」也不準。                           |
| D247       | `DailyReportPanel.jsx`     | 今日收盤分析已完成。                       | 已有收盤分析。                  | 現況 | 同上。                                                                                                      |
| D248       | `DailyReportPanel.jsx`     | 今日預覽事件已更新，共 ${…} 件。           | 預覽事件共 {件數} 件。          | 現況 | 只證明有幾件，不證明「今日已更新」。                                                                        |
| D249       | `DailyReportPanel.jsx`     | 今日資料已收齊，AI 分析會接著更新。        | 收盤分析目前沒有 AI 結論。      | 承諾 | aria-live；這支的條件是有報告、AI 內文為空。                                                                |
| D250、D251 | `DailyReportPanel.jsx`     | 收盤分析尚未開始，明早會自動更新。         | 目前沒有可顯示的最新收盤分析。  | 承諾 | aria-live；與 waiting 標題同句。讀取中、讀取失敗、伺服器正在跑都會走到，前端無法證明「尚未開始」。          |
| D023       | `AnalyzingState.jsx`       | AI 正在分析持股、事件與市場變化，請稍候... | AI 正在分析持股、事件與市場變化 | 承諾 | live 訊號可留，刪「請稍候」。                                                                               |
| D384       | `DatasetTimelineStrip.jsx` | 等待更新                                   | 沒有更新紀錄                    | 承諾 | `aria-label`，報讀會聽到；pending 只證明沒有成功紀錄。                                                      |
| D805、D806 | `useDatasetStatus.js`      | 下一批 ${…}                                | 公布時段 {時間}                 | 承諾 | 印的是 `publishWindowTPE`（上游公布時段），不是受管排程；不說下一批會到。英文同改 `publish window {time}`。 |
| D807       | `useDatasetStatus.js`      | 下一批 ${…} ${…}                           | 公布時段 {時間}                 | 承諾 | 日期取自 `nextRunAt`（排程），不是公布日，不印；時間是 `publishWindowTPE` 的固定時段。英文同改。            |
| D862       | `appMessages.js`           | 整理 FinMind 資料中（最多 12 秒）...       | 整理 FinMind 資料中...          | 承諾 | 進行中句不附完成時間（N3）；這句也會進 aria-live。                                                          |
| D864       | `appMessages.js`           | AI 策略分析中（約15-30秒）...              | AI 策略分析中...                | 承諾 | 同上。                                                                                                      |
| D865       | `appMessages.js`           | AI 串流輸出中（應在 5-10 秒內看到首段）... | AI 串流輸出中...                | 承諾 | 同上。                                                                                                      |

##### 10.4.7 共用文案檔與個股拆解

| 編號       | 檔案                         | 舊句                                                                         | 新句                                                                                               | 標記       | 理由                                                                                                                                                             |
| ---------- | ---------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D640       | `dailyConfirmationStatus.js` | 📈 初步盤後分析完成 · 融資融券資料預計今晚 19:00-21:30 陸續補齊              | `t0-preliminary`：「📈 收盤快版 · 資料確認尚未完成」；其他（空、`legacy`、未知）：「確認狀態不明」 | 承諾       | 時間窗不證明會補。沒有 stage 的舊報告進頁面前會被補成 `legacy`（`reportUtils.js`），契約 9.2 稱它「歷史紀錄」，不能說是快版；示範乙遮罩後 stage 為空，也不能說。 |
| D641       | `dailyConfirmationStatus.js` | 📊 估值＋籌碼已就位 · 融資融券資料預計稍晚補上（通常 19:00-21:30）           | 同上一列，不再看時鐘                                                                               | 承諾       | 只看時鐘就說「已就位」。                                                                                                                                         |
| D642       | `dailyConfirmationStatus.js` | ✅ 今日收盤分析確認完成 · 可輸出 PDF 或存檔備查                              | ✅ 資料確認版已產出                                                                                | 現況       | partial 呼叫時沒傳匯出資格，t1 的 SUMMARY／DATA_ONLY 也走這句，「可輸出 PDF」不成立；能不能輸出由按鈕說。                                                        |
| D643       | `dailyConfirmationStatus.js` | ✅ 確認版已產出 · 準確性仍待補齊                                             | ✅ 資料確認版已產出 · 目前不能輸出 PDF                                                             | 承諾       | 「待補齊」是承諾；擋輸出的原因不只閘門。                                                                                                                         |
| D657、D658 | `dailyReportComposer.js`     | 今日資料整理中，先維持既有計畫。                                             | 目前沒有可用摘要，先維持既有計畫。                                                                 | 現況       | 兩處預設值，沒有 live 訊號的「整理中」。現行到不了，仍要換，免得日後接回。                                                                                       |
| D665       | `dailyReportComposer.js`     | 基本面等待營收、財報或法說資料補齊。                                         | 目前沒有基本面摘要。                                                                               | 承諾       | fallback 條件只是沒有摘要文字。                                                                                                                                  |
| D670       | `dailyReportComposer.js`     | 資料已收齊 · 點下方按鈕開始分析                                              | 這份不是完整的資料確認版                                                                           | 現況       | legacy hero；legacy 的 partial 只在 analyzing 為真時出現，沒有開始鈕。                                                                                           |
| D671       | `dailyReportComposer.js`     | 等明早 08:30 收盤後再開                                                      | 目前沒有可顯示的最新收盤分析                                                                       | 承諾       | legacy hero。現行到不了，仍要換，免得日後接回。                                                                                                                  |
| D676       | `dailyReportComposer.js`     | 等明早 08:30（台北時間）資料補齊。                                           | 收盤分析目前沒有 AI 結論。                                                                         | 承諾       | 複製到剪貼簿的文字。                                                                                                                                             |
| D714       | `dailyReportHelpers.js`      | 資料還在補                                                                   | 資料缺失                                                                                           | 承諾       | `staleStatus = missing`；與 `StaleBadge` 既有 title 同字。                                                                                                       |
| D719       | `dailyReportHelpers.js`      | ${…}（大戶持股沿用前次資料）                                                 | {確認摘要}（外資持股尚未確認）                                                                     | 現況       | 只證明沒有 confirmed；有沒有前次資料可沿用不可證。                                                                                                               |
| D720       | `dailyReportHelpers.js`      | 仍有 ${…} 檔還在等 FinMind 收盤後資料                                        | 仍有 {檔數} 檔尚未完成資料確認                                                                     | 承諾       | `pendingCodes` 的意思同 AutoConfirmCard。                                                                                                                        |
| D721       | `dailyReportHelpers.js`      | FinMind 的收盤後資料還沒到齊                                                 | 尚未完成資料確認                                                                                   | 承諾       | 同上。                                                                                                                                                           |
| D722       | `dailyReportHelpers.js`      | 這是較早版本的分析，當時還沒有補做資料確認                                   | 這份分析沒有確認階段紀錄                                                                           | 現況       | 沒有 stage 只證明沒有紀錄，不證明是較早版本或當時沒確認。                                                                                                        |
| D739       | `dailyRitualCopy.js`         | 資料齊了，剩下的是你的 8 分鐘。                                              | 先看已有的部分，再決定要不要花 8 分鐘。                                                            | 現況       | partial 結論 fallback；「齊了」不可證。                                                                                                                          |
| D741       | `dailyRitualCopy.js`         | AI 分析已完成，等更多摘要資料補齊後會更新這段敘事。                          | AI 分析已完成，這裡沒有摘要。                                                                      | 承諾       | brief 點名句。                                                                                                                                                   |
| D742       | `dailyRitualCopy.js`         | AI 分析仍在彙整中，請稍候。                                                  | 沒有可顯示的總體結論。                                                                             | 承諾       | ready 狀態沒有在彙整。                                                                                                                                           |
| D743       | `dailyRitualCopy.js`         | 等資料補齊後，再寫入可引用的總體結論。                                       | 沒有另外的摘句。                                                                                   | 承諾       | brief 點名句。這一格只印摘句；上一行的總體結論通常取自 AI 內文，不能說沒有結論。                                                                                 |
| D745       | `dailyRitualCopy.js`         | 待今日收盤驗證                                                               | 沒有結果文字                                                                                       | 承諾       | 這是結果文字的代替字，同一列的 ✓／✗ 另外判定，不能寫「尚未驗證」。                                                                                               |
| D746       | `dailyRitualCopy.js`         | 待驗證                                                                       | 沒有結果文字                                                                                       | 現況       | 同上；`DailyPartialState` 的 `hasUsableResult` 以此字比對（附表 D087），要一起換。                                                                               |
| D747       | `dailyRitualCopy.js`         | 尚無昨日紀錄                                                                 | 沒有可計分的判斷                                                                                   | 現況       | 條件是已判對錯的列數為 0，下面仍可能有列；不能說沒有紀錄。                                                                                                       |
| D748       | `dailyRitualCopy.js`         | 尚無本週課責紀錄                                                             | 沒有可計分的判斷                                                                                   | 現況       | 與 waiting 的代替字同句。現行到不了，仍要換，免得日後接回。（`emptyPartial` 沒有讀取者）                                                                         |
| D600       | `accuracyGateUi.js`          | ${…} 這輪先停在收盤快版                                                      | {日期} 這輪先停在這裡                                                                              | 現況       | 持倉資料偏舊時，`legacy` 報告也走這支，不能說是快版。                                                                                                            |
| D601       | `accuracyGateUi.js`          | 這輪先停在收盤快版                                                           | 這輪先停在這裡                                                                                     | 現況       | 同上。                                                                                                                                                           |
| D602       | `accuracyGateUi.js`          | ，還有 ${…} 檔在等 FinMind 收盤後資料                                        | ，還有 {檔數} 檔尚未完成資料確認                                                                   | 承諾       | 只有 `resource = daily` 會走這支；`pendingCodes` 的意思同 AutoConfirmCard。                                                                                      |
| D603       | `accuracyGateUi.js`          | ，FinMind 收盤後資料還沒完全到齊                                             | ，資料狀態未通過檢查                                                                               | 承諾       | 這支的條件是報告未確認，或持倉資料偏舊／缺失；不一定是 FinMind 沒到。                                                                                            |
| D767       | `stockSignalContract.js`     | 個股判定待補                                                                 | 沒有個股 AI 判定                                                                                   | 承諾       | 畫面標籤；程式也拿同一個常數比對，換字時兩邊一起動。                                                                                                             |
| D768       | `stockSignalContract.js`     | 個股判定待補（待 AI 升級補上）                                               | 這檔沒有判定說明。                                                                                 | 承諾       | AI 有給判定、沒給說明時填的也是這句，所以不能寫「沒有判定」；會存進日報，見 10.6。                                                                               |
| D769       | `stockSignalContract.js`     | 明天先等個股 AI 判定補齊，再做加減碼結論。                                   | 目前沒有個股 AI 判定，不做加減碼結論。                                                             | 承諾       | 叫人明天等。現行到不了，仍要換，免得日後接回。                                                                                                                   |
| D771       | `stockSignalContract.js`     | AI 個股分析失敗，請點重試重新產出這批判定。                                  | AI 個股分析失敗，沒有判定。                                                                        | 使用者動作 | 保證重新產出；封存日報沒有重試鈕。契約 2 只鎖標籤「點重試」，不鎖這句。會存進日報，見 10.6。                                                                     |
| D772       | `stockSignalContract.js`     | AI 分析逾時，個股判定尚未產出 · 可在面板重試                                 | 沒有個股 AI 判定。                                                                                 | 承諾       | 條件是 `failed` 或任何錯誤且沒有內文，授權失敗、額度用盡、只缺個股區塊都會走到，不證明逾時；「尚未產出」是 R4 禁用詞；封存日報沒有重試鈕。會存進日報，見 10.6。  |
| D776       | `stockSignalContract.js`     | 尚未跑收盤 AI · 點重新分析後補上個股判定                                     | 沒有個股 AI 判定。                                                                                 | 承諾       | 條件只證明沒有 AI 內文，不證明沒跑；按鈕句不保證按了會補上。會存進日報，見 10.6。                                                                                |
| D779       | `brainRuntime.js`            | 今日分析未明確覆蓋此舊規則，先標記為待更新，避免在缺乏驗證時被當成仍然有效。 | 今日分析未明確覆蓋此舊規則，先標記為未驗證，避免在缺乏驗證時被當成仍然有效。                       | 承諾       | 「待更新」暗示會更新；會存進日報，見 10.6。                                                                                                                      |
| D526       | `StockBreakdownSection.jsx`  | 順風 +${…}% · AI 還沒給結論                                                  | 順風 +{漲幅}% · 沒有個股 AI 判定                                                                   | 現況       | 「還沒」會讀成之後會給；只看個股判定，總體結論可能已有。                                                                                                         |
| D527       | `StockBreakdownSection.jsx`  | 逆風 ${…}% · AI 還沒給結論                                                   | 逆風 {漲幅}% · 沒有個股 AI 判定                                                                    | 現況       | 同上。                                                                                                                                                           |
| D528       | `StockBreakdownSection.jsx`  | 平盤 ${…}% · AI 還沒給結論                                                   | 平盤 {漲幅}% · 沒有個股 AI 判定                                                                    | 現況       | 同上。                                                                                                                                                           |
| D534       | `StockBreakdownSection.jsx`  | ${…} 持續驗證                                                                | {投資理由或產業}                                                                                   | 現況       | 程式補的證據句；沒有任何驗證在進行的訊號，只印原值。                                                                                                             |
| D542       | `StockBreakdownSection.jsx`  | AI 還沒給結論                                                                | 沒有個股 AI 判定                                                                                   | 現況       | 同上；條件是 `validCount` 為 0，不看 AI 內文。                                                                                                                   |
| D551       | `StockBreakdownSection.jsx`  | 資料證據 · 無 AI 評論                                                        | 資料證據                                                                                           | 現況       | 條件只是 tier 為 DATA_ONLY；同一張卡可能有 AI 判定，報告也可能有 AI 內文，所以不說有沒有 AI。                                                                    |

補充：`DailyPartialState.jsx` 的 `{手動啟動狀態}` 就是 D122 的新句「目前不能從本頁手動啟動分析」；它同時供 hero、step、狀態列與行動列使用，所以 D139 這類只帶變數的句子不用改字。`dailyConfirmationStatus.js` 改成 t1、`t0-preliminary`、其他三支，不再看時鐘；只動這個顯示函式，不改任何確認排程。

#### 10.5 其餘句子的處置

「留」的依據逐句在附表；沒有另寫理由的，現況句是標籤、數值單位或有證據的狀態，使用者動作句是按鈕或操作說明。

| 檔案                                                 | 句數 |  改 | 留（現況） | 留（使用者動作） | 不適用 |
| ---------------------------------------------------- | ---: | --: | ---------: | ---------------: | -----: |
| `components/reports/AIInsightSection.jsx`            |    3 |   0 |          2 |                1 |      0 |
| `components/reports/AggregateDailySummary.jsx`       |   10 |   0 |         10 |                0 |      0 |
| `components/reports/AnalysisStageCard.jsx`           |    6 |   1 |          5 |                0 |      0 |
| `components/reports/AnalyzingState.jsx`              |    4 |   1 |          3 |                0 |      0 |
| `components/reports/AutoConfirmCard.jsx`             |    6 |   5 |          1 |                0 |      0 |
| `components/reports/ComplianceNoteCard.jsx`          |    1 |   0 |          1 |                0 |      0 |
| `components/reports/DailyAnalysisCtas.jsx`           |    3 |   1 |          1 |                1 |      0 |
| `components/reports/DailyArchiveTimeline.jsx`        |    4 |   0 |          1 |                3 |      0 |
| `components/reports/DailyEventReviewSections.jsx`    |   24 |   0 |         22 |                2 |      0 |
| `components/reports/DailyHero.jsx`                   |    5 |   1 |          3 |                1 |      0 |
| `components/reports/DailyHitRateChart.jsx`           |    5 |   0 |          5 |                0 |      0 |
| `components/reports/DailyHitRateHistory.jsx`         |   12 |   0 |         12 |                0 |      0 |
| `components/reports/DailyHoldingActions.jsx`         |    1 |   0 |          1 |                0 |      0 |
| `components/reports/DailyPartialState.jsx`           |   82 |  34 |         37 |                7 |      4 |
| `components/reports/DailyReadyMetaDisclosure.jsx`    |    6 |   0 |          1 |                5 |      0 |
| `components/reports/DailyReadyState.jsx`             |   52 |   8 |         37 |                7 |      0 |
| `components/reports/DailyReportEvidenceSections.jsx` |   19 |   3 |         12 |                2 |      2 |
| `components/reports/DailyReportPanel.jsx`            |   10 |   6 |          4 |                0 |      0 |
| `components/reports/DailyReportSections.jsx`         |   21 |   0 |         17 |                3 |      1 |
| `components/reports/DailyReportStateRouter.jsx`      |   19 |   8 |          7 |                3 |      1 |
| `components/reports/DailyReportSummary.jsx`          |   19 |   0 |         12 |                7 |      0 |
| `components/reports/DailyRitualStateToggle.jsx`      |    3 |   2 |          1 |                0 |      0 |
| `components/reports/DailyV3RitualSurface.jsx`        |   19 |   8 |         10 |                1 |      0 |
| `components/reports/DailyWaitingState.jsx`           |   47 |  23 |         16 |                3 |      5 |
| `components/reports/DatasetTimelineStrip.jsx`        |    7 |   1 |          6 |                0 |      0 |
| `components/reports/DiffValue.jsx`                   |    2 |   0 |          2 |                0 |      0 |
| `components/reports/MorningNoteSection.jsx`          |   27 |   0 |         19 |                8 |      0 |
| `components/reports/ReviewGateCard.jsx`              |    6 |   3 |          2 |                1 |      0 |
| `components/reports/RitualModeCard.jsx`              |    5 |   0 |          5 |                0 |      0 |
| `components/reports/SameDayDiffCard.jsx`             |   14 |   0 |         11 |                3 |      0 |
| `components/reports/SourceCompletenessBadge.jsx`     |   12 |   0 |         12 |                0 |      0 |
| `components/reports/StockBreakdownSection.jsx`       |  109 |   6 |         73 |               10 |     20 |
| `components/reports/WeeklyExportNarrativeCard.jsx`   |    2 |   1 |          1 |                0 |      0 |
| `components/common/AccuracyGateBlock.jsx`            |    5 |   0 |          0 |                3 |      2 |
| `components/common/AsOfLabel.jsx`                    |    2 |   0 |          2 |                0 |      0 |
| `components/common/StaleBadge.jsx`                   |   10 |   0 |          1 |                0 |      9 |
| `lib/accuracyGateUi.js`                              |   42 |   4 |         25 |                3 |     10 |
| `lib/analyzeRequest.js`                              |    9 |   0 |          4 |                5 |      0 |
| `lib/safeErrorMessage.js`                            |    4 |   0 |          0 |                4 |      0 |
| `lib/asOfPresentation.js`                            |    2 |   0 |          2 |                0 |      0 |
| `lib/dailyConfirmationStatus.js`                     |    4 |   4 |          0 |                0 |      0 |
| `lib/dailyPartialSurfaceData.js`                     |    6 |   0 |          4 |                0 |      2 |
| `lib/dailyPrintPayload.js`                           |    7 |   0 |          1 |                6 |      0 |
| `lib/dailyReportComposer.js`                         |   31 |   6 |         20 |                5 |      0 |
| `lib/dailyReportDiff.js`                             |   19 |   0 |         19 |                0 |      0 |
| `lib/dailyReportHelpers.js`                          |   16 |   5 |         10 |                1 |      0 |
| `lib/dailyReportVisibility.js`                       |   11 |   0 |          6 |                0 |      5 |
| `lib/dailyRitualCopy.js`                             |   15 |   8 |          7 |                0 |      0 |
| `lib/morningNoteBuilder.js`                          |    5 |   0 |          5 |                0 |      0 |
| `lib/navigationTabs.js`                              |    1 |   0 |          1 |                0 |      0 |
| `lib/reportUtils.js`                                 |    7 |   0 |          7 |                0 |      0 |
| `lib/stockSignalContract.js`                         |   16 |   6 |          8 |                2 |      0 |
| `lib/targetEligibility.js`                           |    1 |   0 |          1 |                0 |      0 |
| `lib/brainRuntime.js`                                |    2 |   1 |          1 |                0 |      0 |
| `lib/dailyAnalysisRuntime.js`                        |    4 |   0 |          4 |                0 |      0 |
| `lib/viewModeContract.js`                            |    2 |   0 |          2 |                0 |      0 |
| `lib/insiderCopy.js`                                 |    1 |   0 |          1 |                0 |      0 |
| `lib/watchlistReference.js`                          |    6 |   0 |          6 |                0 |      0 |
| `hooks/useDatasetStatus.js`                          |   14 |   3 |          0 |                0 |     11 |
| `hooks/useDailyAnalysisWorkflow.js`                  |   53 |   0 |         22 |                0 |     31 |
| `lib/appMessages.js`                                 |    6 |   3 |          3 |                0 |      0 |
| 合計                                                 |  866 | 152 |        514 |               97 |    103 |

#### 10.6 封存日報裡的舊句

這些句子會寫進日報並長期保存。第二支換常數後，舊日報仍會印舊句：

- `stockSignalContract.js`：`個股判定待補（待 AI 升級補上）`、`AI 分析逾時，個股判定尚未產出 · 可在面板重試`、`尚未跑收盤 AI · 點重新分析後補上個股判定`、`AI 個股分析失敗，請點重試重新產出這批判定。`。
- `brainRuntime.js`：`今日分析未明確覆蓋此舊規則，先標記為待更新，避免在缺乏驗證時被當成仍然有效。`

處置：**不回寫封存資料**。在本頁每一個印出的地方——個股拆解的 `resolveVerdict`／`resolveVerdictLine`、`dailyReportComposer` 的 `holdingActions[].reason`（「每檔今日該做」與複製到剪貼簿的文字都讀它；要在 `firstSentence` 切掉句號之前，拿 `change.verdict` 比對）、`BrainAuditSection` 的 `item.reason`——整句逐字等於上列任一句時，改印 10.4 對應的新句；不做部分比對，不碰 AI 寫的文字。持倉抽屜也會讀同一份 verdict，屬於其他頁，不在本契約。

#### 10.7 結案五欄（鐵律 11）與第二支驗收

| 欄                | 內容                                                                                                                                                                                                                                                                                                                                |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| INVARIANT         | 本頁由程式產生的每一句都是有證據的現況或使用者動作，沒有一句承諾之後會有資料、分析或報告                                                                                                                                                                                                                                            |
| DISCOVERY         | 附表第 1、2 節：AST 掃 module graph，加上貼出的 `rg` 輸出                                                                                                                                                                                                                                                                           |
| SURFACES          | 五種 variant × 看得到的字／報讀／剪貼簿；附表第 3 節每一句                                                                                                                                                                                                                                                                          |
| BOUNDARY_MATRIX   | `dailyReport` 有／無 × `analyzing` × `aiError` × `autoConfirmState`（無／checking／waiting／cooldown／error）× 閘門過／不過 × 持倉 `staleStatus` × AI 內文有／無 × 錯誤卡的報告是否等於畫面的報告 × 可否手動啟動 × 有無封存 × 是否合規壓縮 × stage（空／legacy／t0／t1）× tier × 報告來源（當日／歷史退回／選封存）；強制預覽不列入 |
| MUTATION_EVIDENCE | 把任一 10.4 舊句還原，gate 或測試要轉紅；清單在 `config/no-promise-copy-retired.json`，逐句還原由 `tests/scripts/check-no-promise-copy.test.mjs` 固定；由非實作者驗                                                                                                                                                                 |

- 現行 `check:no-promise-copy` 只抓得到 10.4 承諾列 85 列中的 15 列，其餘漏掉。第二支要補到「還原任一舊句就紅」。補法用**退役句清單**（檔案＋整句逐字，範圍限 10.4 列的檔案），不用放寬或加寬通用句型，避免動到其他頁。
- `config/no-promise-copy-exceptions.json` 裡屬於本頁的有 15 筆（16 處），10.4 全部覆蓋，第二支要全部退掉；`accuracyGateUi.js` 的「還在補」是輸入字串、其餘 11 筆屬其他頁，不動。
- 要一起改的測試與基準圖見附表第 6 節；`tests/design-fidelity/daily.test.jsx` 加本契約的逐字斷言，五種 variant 都從真 router 進入，報讀句從 `daily-live-region` 讀，且驗它與畫面是同一份報告。
- 375px 與桌面截圖：waiting、partial、partial-gate、ready 各一張。
- 共用檔只改 10.4 列出的句子；`buildDailyStaleBody` 以外的 `accuracyGateUi.js` 分支、`StaleBadge`、`copyTokens.js` 不動。

#### 10.8 看到但不在本契約處理

- waiting 的指標區「持倉浮動」「5 日命中率」、hero 的「今日盤後」「今日摘要」等標籤沿用，不在缺資料分支。僅當即時持股估值確認為盤中價（`isIntraday` 為真、且未使用已收盤日報數字）時，比照首頁與總覽標成「持倉浮動 盤中」（`partial` 的「你的今日浮動」同步標「你的今日浮動 盤中」），以符合 N1（2026-12-24 補，原文「waiting 的指標區『持倉浮動』『5 日命中率』、hero 的『今日盤後』『今日摘要』等標籤沿用，不在缺資料分支。」）。
- waiting 的「看之前的分析」鈕：它只在沒有可用封存、但有別日報告時出現，那份多半不可用，按下去畫面不變。本契約只改字，鈕要不要拿掉另案。
- 倒數卡數到下一個交易日的 22:35（收盤分析排程的時間），休市日跳過；標籤仍照 D342，不說到時一定有報告（2026-12-26 補，原文「倒數卡數到下一個 08:30，不看交易日；本契約只改它的標籤。」那一刻沒有任何東西會出來，週五還會數到週六）。
- `AnalyzingState` 沒有進度時固定畫 60%。

---

### 契約 11 · 最新一份不是最近交易日時，先說（PD wave 1 · 2026-12-23 · asst-pd（Claude Opus 5.6）獨立複核）

- 最新一份可顯示的報告，日期早於最近一個已收盤的交易日（13:35 前不算當天）時，五種 variant 的第一個元素都是 `[data-testid="daily-outdated-report"]`，逐字：`最新一份是 {M/D}`，下一行 `最近一個交易日 {M/D} 沒有可顯示的收盤分析，下面是 {M/D} 的報告。`（waiting 沒有顯示報告，只寫到「收盤分析。」）任一日期不明就不顯示，不猜。
- 畫面上的報告早於最近一個已收盤的交易日時（含使用者自己選的舊日期），「今日摘要」「今日盤後」「今日儀式 · 完成」「帶一份今日報告走。」「輸出今日 PDF →」「今天真正需要看的股票」改寫該報告的日期；partial 的「先看看今天值不值得花 8 分鐘。」改為「這份是 {M/D} 的報告。」。欄位名（契約 10.1）不變。
- Test lock：`tests/components/reports/outdatedReport.test.jsx`。

---

### 契約 12 · 固定格式晨報區塊（PD-60 · 2026-12-23 · 候選修訂，待獨立簽）

- 新版晨報改用固定結構 `{ schemaVersion, kind: 'morning'|'closing', dataDate, blocks }`，不呼叫 AI、不依賴金鑰。`MorningNoteSection`（看板、`DailyWaitingState` 與 `legacy` 路徑共用）偵測到 `blocks` 時改用 `FixedMarketNoteBlocks` 渲染九段固定區塊（摘要、三個關鍵數字、持股清單過期提醒、影響最大六檔、籌碼變化、本益比區間外個股、相關新聞、近期事件、這份缺什麼）；不含任何互動式「可以嗎？」選項。
- 6/15 以前的舊格式（只有 `sections`／`headline`／`summary`）維持原渲染路徑，不中斷舊資料讀取。
- 最新一份比 `resolveLastTradingDayKey(requestedTradingDay)` 舊時，卡片在區塊前先顯示 `[data-testid="morning-note-outdated-notice"]`，明確標出「這份是 {M/D} 的晨報（資料日 {M/D}），{M/D} 的還沒產生。」；沒有 `requestedTradingDay` 或 `loadAvailability === 'temporarily-unavailable'` 時不顯示。
- 合規壓縮模式（`insider-compressed` 或 `complianceMode === 'insider'`）不渲染個股表格與個股新聞連結，改顯示合計限制說明。
- 所有連結僅允許 `http:`／`https:`；數字沿用 `src/lib/dayValuation.js`，缺數字顯示「—」，缺籌碼顯示「沒有資料」；負值不使用紅色。
- 三個數字是「當日損益」（晨報寫「{M/D} 損益」）「未實現損益」「市值」。各段標題：「影響最大的六檔」「籌碼跟前一天不一樣的」「價格跑出自己歷史本益比區間的」「跟你持股有關的新聞」「今天和接下來幾天的事件」（收盤分析寫「接下來幾天的事件」）「這份缺什麼」。持股清單 14 天以上沒變才多一段提醒，所以平常是八段。
- 三個數字正值用橘色、負值用深灰、零和沒有值用黑；表格裡的數字一律黑。
- 寬 560px 以下，籌碼放第二行、表頭不印「籌碼」；寬 520px 以下，三個數字改成一欄。
- 合規壓縮逐字：「這個組合只看合計，不列個股明細。」「…不列個股籌碼變化。」「…不列個股估值區間。」「…不列個股新聞。」「…不列個股事件。」（2026-12-24 補：舊式 AI 報告進門保留合計版畫面，將 AI 自由文字換成「這個組合只看合計。這份分析會寫到個股，所以不列。」並先記下 `insiderActionCue` 供 PDF 合規閘門使用；舊式晨報清空 `headline`、`summary`、`lead`、`focusPoints`；`ReviewGateCard` 只寫「還有 N 件待復盤」，不列事件標題。報告進門只留 `REPORT_KEPT_FIELDS` 列出的欄位，沒列的一律不進畫面；`AnalysisStageCard` 只寫「外資持股尚未確認：N 檔」，不印代號；跨組合事件不列。）
- 首頁的晨報卡下方有「看完整收盤分析 →」或「看目前的收盤分析 →」。
- 沒算進三個數字的揭露與來源日期：
  - 晨報第一張數字標籤寫「{M/D} 損益」（收盤那天），收盤分析照舊「當日損益」。
  - 有沒算進去的持股時，`stats` 區塊下方加一行小字（手機寬度也看得到）：全為權證寫「三個數字不含 N 檔權證，收盤檔沒有收權證，所以會跟首頁不同。」；不全為權證寫「三個數字不含 N 檔沒有 {M/D} 收盤價的持股。」。「這份缺什麼」：（2026-12-24 候選修訂，待獨立簽）一般組合寫「{N} 檔持股沒有 {M/D} 收盤價，沒算進損益和市值：{名稱1}、…。」（全為權證改「權證」；最多列 5 檔，超過寫「等 {N} 檔」，寫法比照 `HoldingsPanel`）；合規壓縮（只看合計的組合）不列名稱與代號，只寫「{N} 檔持股沒有 {M/D} 收盤價，沒算進損益和市值。」；晨報與收盤分析共用同一支，兩邊一致。
  - 「這份缺什麼」有才印：「報酬率不含 N 檔零成本持股。」「報酬率不含 N 檔成本未確認持股。」「N 檔沒有前一天收盤價，市值有算，當日損益沒算到。」；持股清單最後變動日等於資料日且 `exact: true` 時印「持股清單 {M/D} 改過，當日損益是用改過的股數、從前一天收盤價算起，不是從你的買價。」；當天有持股除權息／減資／分割時印「{名稱}{M/D} 除息，漲跌和損益是跟除息前比的，股息沒有加回。」（依種類換字；合規壓縮寫「有持股今天除權息，…」，不列名稱）。
  - 新聞標題改成「跟你持股有關的新聞（收到 {M/D HH:MM} 為止）」（無時間只寫日期，每天皆然）；清單空的寫「到 {M/D HH:MM} 為止沒有。」（若新聞本身已過期仍保留「新聞只到 {M/D}。」）；每則新聞後面加 `M/D`。
  - 官方事件還沒收到時仍列出內建行事曆接下來幾天的事件，並保留「官方事件（除權息、CPI、央行、財政部）還沒收到，事件只有固定行事曆。」；來源 `reason` 以 `partial_failed` 開頭時也寫進「事件有來源沒抓到」。
  - 籌碼變化為空但有 N 檔前後兩天籌碼不齊時，寫「有資料的沒有變化，N 檔沒有前後兩天的籌碼可以比。」。
  - 第一句有平盤時加上「N 檔平盤」（0 不寫）；持股清單停更提醒的「那 N 檔」不含現金。
- 手機寬度時，影響最大的六檔把籌碼放到第二行，股名不得一字一行。
- 純文字版目前沒有接到畫面（`renderMorningNotePlainText` 已支援固定格式輸出，保留給未來匯出／列印接線）。
- Test lock：`tests/components/MorningNoteSection.test.jsx`、`tests/components/FixedMarketNoteBlocks.test.jsx`、`tests/lib/fixedMarketNote.test.js`。

---

### 契約 13 · 固定格式收盤分析與無金鑰手動 AI 按鈕（PD wave 2 · 2026-12-23 · 候選修訂，待獨立簽）

- 當目前選中或最新可顯示的報告帶有 `reportFormat: 'fixed'`（固定格式，無 AI、無預測）時，`DailyReportStateRouter` 必須切到 `variant = 'fixed'`（`data-daily-state="fixed"`），交由 `FixedClosingReportView` 直接渲染共用的 `FixedMarketNoteBlocks`，**不得**進入 legacy AI 結論卡、**不得**套用 AI 專用準確性閘門、**不得**合成買賣建議（`holdingActions` 維持空陣列）。
- `fixed` 是第六種 variant。契約 9.1（「歷史命中率」按鈕）、契約 10（不承諾）、契約 11（過期提示）照樣適用。9.3 的「無法評分」在固定格式改寫「這份沒有預測」。9.2 的 FinMind 確認、10.4 的「且須有 AI 內容」不套用在固定格式。`waiting` 優先於 `fixed`。合規壓縮時不列封存日期。
- 固定格式收盤頁固定顯示清楚標籤「固定格式（無 AI，無預測）」，並保留：資料日與確認階段（`t0-preliminary` 收盤版 / `t1-confirmed` 確認版）、封存日期切換、PDF／列印輸出（當天只有確認版能匯出，過往日報不限），以及手動用 AI 分析按鈕。「收盤版」「確認版」的字用 `--ink-soft`，只用邊框區分，不用綠色。
- 固定字：
  - 標題「{M/D} 收盤分析」，下面一行「已含 {日期} 盤後籌碼」（沒到齊加「（{a}/{b} 檔）」）或「{日期} 收盤版」，再一行「產生時間：{時間}」。
  - 按鈕：「輸出 PDF」「產生 PDF 中…」「手動用 AI 分析」「執行 AI 分析中…」。封存標「分析歷史」，最多 14 份。
  - 失敗：「目前無法輸出 PDF，請稍後再試。」「這份固定格式報告缺少區塊內容。」
  - 命中率歷史：狀態「初步 · 固定格式（無預測）」或「已確認 · 固定格式（無預測）」，第二行「固定格式（無 AI），不列入命中率平均」。
- 手動 AI 分析按鈕按下去若後端回傳 `503` / `code: 'AI_NOT_CONFIGURED'`（未設定 AI 金鑰）：
  - 前端立即停止轉圈，**不得**重試 fallback、**不得**覆寫或清空目前顯示的報告、**不得**寫入 `analysis-history`、**不得**把舊報告當成新結果顯示。
  - 固定格式頁在按鈕下方和提示訊息都寫「目前未設定 AI 金鑰，無法執行手動 AI 分析。」；其他畫面只有提示訊息。
- `DailyHitRateHistory` 與 `DailyHitRateChart` 遇到 `source === 'fixed-no-prediction'` 的紀錄時，顯示「這份沒有預測」，**不得**寫成「0%」、**不得**算進平均分母。
- PDF／列印（`daily-print-render.js`）遇到 `reportFormat === 'fixed'` 時，P8 顯示固定格式摘要與「這份收盤分析為固定格式，沒有預測與命中率」，**不得**出現「由 AI 補上」或「資料累積中」。列印只印這份報告的數字；沒有資料來源的句子不印。
- 讀取歷史報告失敗（`analysisHistoryStatus.status === 'error'`）時，不得顯示「沒有可顯示的收盤分析」或「目前沒有可顯示的最新收盤分析。」；有舊報告時顯示「收盤分析讀取失敗，下面是這台裝置上次存的 {日期}。」，沒有舊報告時顯示「收盤分析讀取失敗，請稍後再試。」（2026-12-24 補 · D3）。
- Test lock：`tests/components/reports/fixedClosingReport.test.jsx`。

---

### 契約 14 · 今日損益缺報價揭露（PD-93 · 2027-01-01）

- 單一讀側來源：`src/lib/dailyPnlAggregate.js` 的 `readReportTodayPnl(report)` 與 `withTodayPnlCoverage(report)`（只讀不寫回報告，支援千分位如 `1,080`）：
  1. `pricedTodayPnlCount` 與 `missingTodayPnlCount` 皆可由 `parseNonNegativeCount` 讀出時，沿用原值；`withTodayPnlCoverage(report)` 直接回傳原物件參照。
  2. 任一檔數欄不可讀且 `report.changes` 非空時，以共用的假 0 判斷與 `summarizeTodayPnlCoverage(report.changes)` 重數檔數；讀舊報告重數時，若該列同時具有 `change` 與 `changePct` 兩欄、兩欄皆不可讀且 `todayPnl === 0`，該列視為沒報價（`change: 0, changePct: 0, todayPnl: 0` 為真平盤照算有報價；列中無 `change`／`changePct` 兩欄者照原行為；產製端當場算不變）。全缺為不可計算（不印 0），部分缺沿用存檔合計不重加並標示缺檔數。`withTodayPnlCoverage(report)` 會回傳顯示用副本（原物件不動），把假 0 列的 `todayPnl` 換成 `null` 並填入重數後的兩個檔數；`sanitizeDailyReportForHoldings`（過濾 `changes` 前）、`DailyReportPanel` 匯出 PDF 的 `redactReportForAggregateOnly(withTodayPnlCoverage(source))`、`normalizeDailyPrintPayload`、`holdingDetailDossier` 皆經過它，不各自判斷是否重數。
  3. 檔數不可讀且無 `changes`（或為空）時，合計可讀則加註「（沒存幾檔沒報價）」，合計不可讀則印「—」。
- `DailyReportSummary` 沿用「無法計算（N 檔今日無報價，未計入）」「±X（N 檔今日無報價，未計入）」「±X（沒存幾檔沒報價）」「—」。合規壓縮模式展開的 `HoldingsChanges` 有收到 `report` 時，改以 `readReportTodayPnl(report)` 驅動 `AggregateDailySummary` 的合計與缺報價註記（全缺沿用 `AggregateDailySummary` 既有 `—` 寫法，未收 `report` 的呼叫端不變）。
- **（2027-01-02 補，PD-107 漲跌家數缺值揭露）** 固定格式晨報／收盤摘要（`fixedMarketNote`）、壓縮版異常波動（`AnomaliesSection`）與事件連動摘要（`EventCorrelations`／`AggregateDailySummary`）共用 `countChangeDirections` 計算漲／跌／平盤／缺漲跌檔數：沒有漲跌資料的不計入漲、跌或平盤，且缺值筆數大於 0 時多印「另有 N 檔沒有漲跌資料」，0 檔時不印。
- **（2027-01-02 補，PD-107 同日版本差異缺今日損益）** `dailyReportDiff` 與 `SameDayDiffCard` 在新舊兩版恰有一版缺今日損益時，不得宣稱「目前沒有偵測到實質差異」或「本日無差異」，改印「今日損益：有一版沒有資料，沒辦法比」；兩版皆缺今日損益時改印「今日損益：兩版都沒有資料，沒辦法比」，同樣不得宣稱「目前沒有偵測到實質差異」或「本日無差異」；兩版皆有今日損益且相同時維持原句。
- 「持倉浮動」退回使用報告數字三處（`DailyReportPanel`、`DailyWaitingState`、`dailyPartialSurfaceData`／`DailyPartialState`）：全缺主值印「—」，缺幾檔或未存缺檔數於同格副標補註「N 檔今日無報價，未計入」或「沒存幾檔沒報價」；即時持股估值與缺 0 檔齊全報告維持不變。
- 列印／PDF（`dailyPrintPayload`＋`public/daily-print-render.js`）：全缺不印 0（`kpi-today-pnl` 印 `--`），`kpi-today-pnl-sub` 維持單日非比較（契約 7），有缺檔或未存缺檔數時補註「N 檔今日無報價，未計入」或「沒存幾檔沒報價」。
- 沿用既有 class，不加新 CSS、不動 `src/index.css`。

---

## 違反契約 = 下列 PR 拒絕 merge

任一條失守，`tests/design-fidelity/daily.test.jsx` 一個 case 紅燈 → CI 卡 → merge 不過。

PR template 中「Design fidelity」勾選為必填。

---

## Refs

- Decision: `docs/decisions/2026-06-11-design-fidelity-gate.md`
- Canonical render: `docs/design-handoff/2026-06-09設計交接檔/project/v2/panes.jsx`
- Spec: `docs/design-handoff/2026-06-09設計交接檔/project/v2/DAILY-PAGE-SPEC.md`
- 契約 10 附表: `docs/design-handoff/2026-06-09設計交接檔/project/v2/DAILY-PAGE-NO-PROMISE-INVENTORY.md`
