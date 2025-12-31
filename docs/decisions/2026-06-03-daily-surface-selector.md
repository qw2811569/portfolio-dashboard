# 2026-06-03 Daily Report Surface Selector + Archive PDF Block (W2)

> 🜕 **本檔的 archive PDF hard block 已被使用者回報後撤銷，勿照本文補回。**
> `ea430b1a`（2026-06-09 `fix(daily): always allow 收盤分析 PDF export + restore manual analyze CTA`）
> 把 `isExportable` 改成 `isPrintable`、`exportBlockReason` 只剩 `not-printable`，
> **沒有任何 producer 會再指派 `archive-context-not-synced`**——選擇器只會給
> `not-printable`。（2026-08-27 Codex R14 更正：這裡原本寫「在 runtime 已不存在」，
> 那句太滿。這個字串仍散在 runtime 裡，是**死碼**：
> `src/lib/dailyPrintPayload.js:47` 的型別聯集還列著它、`:1344` 還有它的訊息分支；
> `src/components/reports/DailyReadyState.jsx:590`、
> `DailyReportStateRouter.jsx:349,553`、`DailyReportEvidenceSections.jsx:373`
> 都還在 `=== 'archive-context-not-synced'` 比對——那些分支現在永遠是 false。
> 照原文去 grep 的人會找到六處然後懷疑自己讀錯決議。清這批死碼是另一支 PR
> 的事，本檔只負責把話說準。）
> `tests/lib/dailyReportSurfaceSelection.test.js` 有一條測試釘住它
> （「allows a cross-date archive PDF even when dashboard context is still current」）。
> 撤銷理由記在 `src/lib/dailyReportSurfaceSelection.js` 該段註解：PDF template 本來就序列化報告
> 自己的 holdings / morning-note snapshot，不會混進今天的 dashboard context；
> 真要提醒改做 soft warning，不是 hard `isExportable: false`。
> 其餘（`selectDailyReportForSurface` 作唯一 entry point、`allowInFlightToday` 拆旗標、alias 語意）仍現行。

**狀態**：✅ 決議 · Wave 2
**Owner**：Daily report panel / ritual surface / PDF export
**範圍**：`DailyReportPanel.jsx`、`dailyReportRuntimeSelection.js`、`dailyPrintPayload.js`、`DailyReadyState.jsx`、`DailyReportEvidenceSections.jsx`、`DailyReportStateRouter.jsx`
**Supersedes**：`2026-05-16-daily-report-alias-semantics.md` 的「Non-Decisions」段（`exportDailyReport` archive-following 條目）+ `selected ritual` 段中關於 PDF 的「until product decides otherwise」措辭

## Decision

W2 加入 `selectDailyReportForSurface(intent, ctx)` 作為 UI surface 選 daily report 的唯一 entry point。同時把 archive-date PDF export 從「未來再決定」改成「W2 起 block · 直到 W3 historical context snapshot 上線才解鎖」。

### 1 · Surface selector API

新增 `src/lib/dailyReportSurfaceSelection.js`：

```js
selectDailyReportForSurface(intent, ctx) → {
  report, renderContext, sourceTier, diagnostics,
  isPrintable, isExportable, exportBlockReason, disclaimers
}
```

**Intent 表**（W2 wire 前 3 個 · 後 2 個只定義 intent 不 migrate）：

| Intent               | W2 wire?                         | Surface                                                                                                | Floor tier                         | Cross-date context 行為                                                                                 |
| -------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `today`              | ✅                               | DailyReportPanel current section · DashboardPanel headline 的 `resolveRuntimeDailyReport` adapter 路徑 | data-only + `allowInFlightToday`   | n/a — 永遠是當日                                                                                        |
| `archive-preview`    | ✅                               | DailyReportPanel 選 archive 後的 panel 顯示                                                            | data-only · 可帶 `allowDiagnostic` | 允許 returnable + disclaimer chip                                                                       |
| `export-pdf`         | ✅                               | PDF export 動作（3 個 button site）                                                                    | full + `t1-confirmed`              | `reportDateKey !== todayDateKey` → `isExportable=false, exportBlockReason='archive-context-not-synced'` |
| `dashboard-headline` | ⏸️ 定義 intent 不 migrate engine | DashboardPanel headline                                                                                | summary                            | 不取 archive                                                                                            |
| `prompt-template`    | ⏸️ 定義 intent 不 migrate        | prompt builders（非 UI surface · W5 才動）                                                             | summary                            | 非 UI                                                                                                   |

### 2 · `requiredLevel: 'any'` 換 `allowInFlightToday`

原 runtime selection 用 `requiredLevel: 'any'` 同時表「無 tier 限制」+「today 進行中時允許 pending/running」。W2 拆成兩個顯式 flag：

- `requiredLevel`：明確的 tier 下限（`data-only` / `summary` / `full`）
- `allowInFlightToday`：當 `report.dailyAnalysisStage ∈ {pending, running}` 且 `dateKey === todayDateKey` 才放行

UI surface 不可再直接傳 `requiredLevel: 'any'`。

### 3 · `renderContext` schema

`renderContext` 是 selector 回傳的 cross-context bundle（B + C 共用）：

```js
{
  report, reportDateKey, requestedDateKey, todayDateKey,
  sourceTier,                            // 'full' | 'summary' | 'data-only' | 'in-flight' | 'diagnostic' | 'none'
  portfolioId, portfolioName,
  holdings, holdingsDateKey, holdingsSnapshotTier,        // 'current' | 'historical' | 'none'
  morningNote, morningNoteDateKey, morningNoteSnapshotTier,
  totalVal, viewMode, analysisHistory,
  marketBenchmarkStatus, x1Benchmark, disclaimers,
}
```

**Snapshot tier 規則**：

- `current` — 來自當前 runtime props
- `historical` — 來自 W3+ historical snapshot（W2 沒這條路 · 但 schema 留好）
- `none` — 缺值

### 3.1 · renderContext 的比較欄位改由 HPI 提供（PR-HPI-6 生效）

PR-HPI-6 merge 時，§3 `renderContext` 的 `marketBenchmarkStatus`、`x1Benchmark` 兩欄移除，改為 `holdingsPriceIndex`（形狀與規則見 `DAILY-PAGE-DESIGN-LOCK.md` 契約 7）。`src/lib/dailyReportSurfaceSelection.js` 只傳遞已正規化的這一份，不自行讀 X1 或 HPI hook；VM PDF 與 localStorage fallback 用同一份。比較日期與日報日期的判斷：先將 `renderContext.reportDateKey` 與 `state.data.vsBenchmark.latestDate` 各自驗證並正規化成同一個 `YYYY-MM-DD` calendar date key，再比較；任一鍵缺失／無效或兩鍵不同 → `unavailable`／`report_date_mismatch`，不得以字串原值直接比較，也不得以今日日期補缺；原因在比較當下決定並保留在 `holdingsPriceIndex.reason`。PR-HPI-6 之前 §3 原樣有效。

### 4 · Archive PDF block 政策

當 `intent === 'export-pdf'` 且 `reportDateKey !== todayDateKey` 且 `holdingsSnapshotTier !== 'historical'` 且 `morningNoteSnapshotTier !== 'historical'`：

- `isExportable = false`
- `exportBlockReason = 'archive-context-not-synced'` 🜕 **已撤銷（`ea430b1a`）**：現在 `isExportable = isPrintable`，reason 只剩 `not-printable`
- UI 顯示：disabled state · visible copy `歷史持倉快照尚未同步，暫不輸出 PDF` · `aria-disabled="true"` · `title` 帶同字串

**同日 t1 例外**：當 `reportDateKey === todayDateKey` 時即使 archive 仍可 export（t1 升級 t0 的常見情境）。

**Reject Option β**（PDF 內加 warning header）：仍會產出含錯資料的 artifact · 違反 Cluster C root cause。

### 5 · `isPrintableDailyReport()` overload

`dailyPrintPayload.js:192` 加 2 個簽名：

```js
isPrintableDailyReport(report) // 舊 · report-only full/t1 · 不變
isPrintableDailyReport(report, context) // 新 · 看 reportDateKey vs todayDateKey + tier
isPrintableDailyReport({ report, context }) // 新 · adapter form
```

`writeDailyPrintPayload()` (`:1173`) 改用新簽名：`isPrintableDailyReport(ctx?.dailyReport, ctx?.renderContext || ctx?.context)`。

新增 `WritePayloadFailureReason` value：`archive-context-not-synced`。同步更新 `resolvePdfExportErrorMessage()` 對應 copy。
（🜕 已撤銷（`ea430b1a`）——這個 reason 不再由 selector 產生。）

### 6 · `resolveRuntimeDailyReport()` legacy compatibility

`dailyReportRuntimeSelection.js:25` 的 `resolveRuntimeDailyReport()` 是**多用途 resolver**（不只 UI · 也用於 persistence / bootstrap / snapshot · 6 個 callers）：

- `src/hooks/usePortfolioBootstrap.js:347`
- `src/hooks/usePortfolioPersistence.js:296`、`:313`、`:425`
- `src/hooks/usePortfolioSnapshotRuntime.js:89`
- `src/hooks/useRoutePortfolioRuntime.js:284`
- `src/components/overview/DashboardPanel.jsx:1717`
- `src/components/reports/DailyReportPanel.jsx:391`

**鐵律**：W2 不改 `resolveRuntimeDailyReport()` 的行為或回傳。若 UI surface 需要 surface-specific 邏輯（disclaimer · isExportable · exportBlockReason），由 UI caller 自己再 call `selectDailyReportForSurface()`；persistence 路徑保持純 runtime selection 不接 surface 層。

避免 P0：盲目 delegate 會讓 persistence 把 in-flight pending report 存成 canonical report · 或把 archive disclaimer 寫進 storage sync。

### 7 · ESLint guard

`eslint.config.js` 加 `no-restricted-imports` rule，scope 到：

- `src/components/**/*.{js,jsx}`
- `src/pages/**/*.{js,jsx}`
- `src/hooks/useRoute*Page.js`

擋 `selectLatestDailyReport` named import from `dailyReportContract.js`（pattern 比對 import source string 末尾 `dailyReportContract.js`）。

Allow（不在上述 scope 內 · 自動 allow）：

- `src/lib/dailyReportSurfaceSelection.js`（surface selector 內部用）
- `src/lib/dailyReportRuntimeSelection.js`（runtime selection 內部用）
- `tests/**`

`src/lib/dashboardHeadlineEngine.js:341`、`:531` 和 `src/lib/promptTemplateCatalog.js:230` **不在 scope 內**（lib 自己），不需 lint disable，但加 `// TODO(W5): migrate to selectDailyReportForSurface('dashboard-headline' | 'prompt-template')` 註記。

### 8 · 三個 button render site

W2 不引入新 `DailyPdfExportButton.jsx` component（避免大重構）。直接更新三個 render site：

- `src/components/reports/DailyReportStateRouter.jsx:27-41`（hidden t0 slot）
- `src/components/reports/DailyReadyState.jsx:724-754`（ready button）
- `src/components/reports/DailyReportEvidenceSections.jsx:365-390`（evidence button）

三處統一 prop chain 接 `exportBlockReason` + 顯示 disabled state + visible copy。

### 9 · 測試紀律

- `tests/lib/dailyReportSurfaceSelection.test.js` — 6 selector core cases（per 2026-06-03 Codex R1 Section 5）
- `tests/integration/dailyReportSurfaceSelector.integration.test.jsx` — Panel → writePayload → localStorage → window.open 整鏈：**不 mock selector · 不 mock writeDailyPrintPayload · 真 in-memory storage（pattern 同 `tests/components/dailyPdfExportButton.test.jsx:81-103`）· spy `window.open`**
- 既有 archive PDF success test flip 成 blocked：`tests/components/dailyPdfExportButton.test.jsx:283-321` archive case + `:501-558` benchmark archive case
- `tests/components/DailyReportStateRouter.test.jsx` 加 `exportBlockReason` forwarding 斷言
- `tests/components/DailyReadyState.test.jsx` / `tests/components/DailyReportEvidenceSections.test.jsx` 各加 disabled visible copy 斷言

per `feedback_test_mocks_hide_prod_integration_bugs`：integration test 必須真路徑 · 不可全 mock。

## Non-Decisions

- `dashboardHeadlineEngine` / `promptTemplateCatalog` 的 `selectLatestDailyReport` migration 延 W5
- W3 historical context snapshot 設計細節（W2 schema 留欄位 · 不實作邏輯）
- `useRouteDailyPage.js:89` preview-without-payloadKey 留 W4/W5
- `holdingDetailDossier` 用 `isUsableDailyReport(..., 'summary')` 不走 selector（W2 之外）

## Conflict resolution with 2026-05-16 alias decision

2026-05-16 寫的這幾條 W2 起作廢：

1. `selected ritual` 段中 `:42`：「Do not use it for product paths intentionally scoped to today's current report, including the current Daily PDF export until product decides otherwise」→ W2 已決議 PDF export 走 surface selector，不再「until product decides」。
2. `action target` 段 `:52`：「Wave 2b keeps PDF on current panel-visible report, while feedback follows `selectedRitualReport` so archive feedback is logged against the selected archive id/date」→ W2 PDF gate 改由 `selectDailyReportForSurface('export-pdf')` 決定 · 不再硬綁 panel-visible · 但 archive 跨日仍 block。Feedback 部分不變。
3. Non-Decisions `:60-61`：「Keep `exportDailyReport = panelDailyReport ?? dailyReport`; archive-following export is a future product decision」→ W2 起 `exportDailyReport` 由 surface selector 決定 · archive-following（同日 t1）允許 export · 跨日 archive 明確 block。
