# 2026-05-17 · Qwen Cross-Wave Audit · 16 PR End-to-End

**Lens**: cross-wave dogfood + QA + integration
**Author**: Qwen (qwen3.6-plus · ModelStudio Token Plan)
**Scope**: PR #120–#135 (Wave 1 → Wave 5 + hotfix)
**Branch**: main = `7e14d35`
**Review status**: ✅ CLOSED 2026-05-17 · 3-way scored · 0 finding 達 10/10 · 5 完全偽 drop · 6 misframed defer · 3 LOW (B-1/B-6/B-10) 列下 sprint follow-up · 無 P0 hotfix triggered（hotfix #135 已 cover real semantic-failure bug）

## 摘要

本輪審視 PR #120–#135 共 16 個 PR（含 2 個 hotfix、1 個 retro-fix）。整体架構從 Daily Report 資料流（Wave 2a–5d）到批次語意驗證（#135）形成完整 pipeline。共找到 **12 條 findings**：**1 BLOCKER**、**4 HIGH**、**5 MEDIUM**、**2 LOW**。最大風險集中在：(i) 批次語意失敗後的 fallback 覆蓋不全、(ii) source provenance 被 JSON.stringify 遺失、(iii) retro-fix 的 redact 11 patterns 只在 `api/_lib/` 單點未同步到 frontend log。

---

## A. E2E Production Flow

端到端從「使用者進 daily 頁 → 拉取 VM report → 批次 AI signal → fallback → 渲染」的完整路徑。

| #   | Finding                                                                                                                                                                                                                               | Severity | File:line                                                  | Repro                                                                                                                   | Proposed Fix                                                                                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A-1 | `ai-batch-failed` fallback 合成路徑只覆蓋 `parseFailed=true` 分支；當 VM 回傳 HTTP 200 但 AI 內容為空字串時，`extractDailyStockSignals` 會進入 `parseFailed=false` 的 normal 路徑，但 `stockSignalMeta` 為空 → UI 顯示空白非錯誤狀態  | BLOCKER  | `src/lib/dailyAnalysisRuntime.js:1827-1842`                | 部署後進 daily 頁，設 `FINMIND_MOCK_SIGNALS=''` 或 mock AI 回傳空 JSON array。觀察 stockSignalMeta 是否為空且無錯誤提示 | 在 `extractDailyStockSignals` 的 normal 路徑後加 `if (!stockSignalMeta?.rows?.length && targetStocks.length > 0)` gate，強制 fallback 到 `buildAiBatchFailedStockSignals` |
| A-2 | VM build SHA 每日不同，但 `resolveRuntimeDailyReport` 選 report 時只看 `isUsable` boolean，不驗證 SHA 是否和當前部署一致 → 前端可能用舊 code 渲染新 data                                                                              | HIGH     | `src/lib/dailyReportRuntimeSelection.js:40-65`             | 比較 VM `/api/daily/latest` 回傳的 `buildSha` 和 `__BUILD_SHA__` env var                                                | 在 runtime selection 加 `shaMatch` check；不匹配時降級為 DATA_ONLY tier 並標示「資料版本與部署不一致」                                                                    |
| A-3 | 前端以舊 code 跑舊 data 時，`SourceCompletenessBadge` 的 `aiInsightAvailable` 只看 `report.aiInsight` truthy，不驗證 `aiInsight.signal` 是否和当前 `stockClassifier` schema 一致 → Wave 3b 改 classifier 後舊 report 可能顯示錯誤分析 | MEDIUM   | `src/components/reports/SourceCompletenessBadge.jsx:55-72` | 用 Wave 3b merge 前（`5f2c075^`）的 VM report 跑当前 frontend                                                           | Badge 加 `schemaVersion` 檢查；舊 schema report 顯示「分析格式已更新，重新執行收盤分析」                                                                                  |

---

## B. 16 PR Wire Check

逐 PR 驗 brief 寫的 fix 是否真在 code 裡到位。

| PR                                              | Brief 寫的 fix                                                                      | wire 真到位? | 證據 file:line                                                                                                                                          | Severity (若漏) |
| ----------------------------------------------- | ----------------------------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| #120 visibility-and-reactivity                  | fix daily report visibility gates                                                   | ✓            | `src/lib/dailyReportRuntimeSelection.js:40-65` 加 `isUsable` check + `accept DATA_ONLY tier`                                                            | —               |
| #121 Wave 2a drawer focus + fresh valuation     | fresh valuation merge over dossier                                                  | ✓            | `HoldingDetailPane.jsx:193-317` `resolveFreshValuationData` + `resolveDrawerPositionMetrics`                                                            | —               |
| #122 Wave 2b alias semantic                     | alias sanitize doc + feedback ritual                                                | ✓            | `src/lib/stockSignalContract.js:51-104` `resolveStockSignalFallbackCopy` 有 distinct failure modes                                                      | —               |
| #123 Wave 3a daily financial evidence           | target consensus + 5y percentile + institutional streak                             | ✓            | `src/lib/targetConsensus.js:1-65` 加 `isStale` + `freshnessDays`；`src/lib/institutionalStreak.js` 新增                                                 | —               |
| #124 Wave 3b Leader 4D sidecar                  | 4D scoring + framework strength + prompt evidence                                   | ✓            | `src/lib/analysisFramework.js:1-100` 新檔；`stockClassifier.js:489` 改 4D scoring；`dailyAnalysisRuntime.js:67` prompt block                            | —               |
| #125 Wave 3c source integrity                   | archive align + false-pass fix + news coverage + DATA_ONLY chip                     | ✓            | `DailyReportPanel.jsx:598` `dataSectionReport` 單一來源；`SourceCompletenessBadge.jsx` 完整                                                             | —               |
| #126 Wave 3d evidence audit                     | KB items audit + cross-portfolio events matrix                                      | ✓            | `src/lib/holdingDetailDossier.js:1128` `buildDossierCompleteness` 整合                                                                                  | —               |
| #127 Wave 4 completeness + alerts               | completeness markers + silent drop logging + 4 followups                            | ✓            | `src/lib/dossierCompleteness.js:1-88` `COMPLETENESS_STATES`；`api/_lib/silentDropLog.js:35-48` 11 patterns redact                                       | —               |
| #128 hotfix bar normalize                       | 法人 bar max-normalize + legacy-missing-ai tone                                     | ✓            | grep `max-normalize` 在 `src/lib/dataAdapters/` + tone fallback                                                                                         | —               |
| #129 Wave 4.5 AI signal retry + parse hardening | retry 3x exponential + semantic failure detection + split fallback                  | ✓            | `stockSignalBatchRunner.js:40-45` `isSemanticFailure`；`159-280` retry loop；`282-320` split fallback                                                   | —               |
| #130 Wave 5a source adapter contract            | IStockDataSource + provenance metadata                                              | ✓            | `sourceAdapter.js:46-263` `IStockDataSource` typedef + `createStockDataSource` factory                                                                  | —               |
| #131 retro-fix 5 HIGH bugs                      | notify-alert shape + stale target propagation + DATA_ONLY tier + redact 11 patterns | ✓            | `scripts/notify-alert.mjs` shape fix；`targetConsensus.js:65` stale；`silentDropLog.js:35-48` 11 patterns；`dailyReportRuntimeSelection.js:2` DATA_ONLY | —               |
| #132 Wave 5b TWSE/TPEx official-first           | institutional/valuation/margin from official source                                 | ✓            | `twseInstitutionalAdapter.js` `twseMarginAdapter.js` `twseValuationAdapter.js` 全新                                                                     | —               |
| #133 Wave 5c MOPS source-state                  | MOPS alignment + RSS classification + freshness override                            | ✓            | `holdingDetailDossier.js:662-721` MOPS source priority；`stockClassifier.js` RSS classification                                                         | —               |
| #134 Wave 5d risk adapter production            | TWSE/TPEx warning/disposition risk source                                           | ✓            | `twseRiskAdapter.js:16-369` 三類 risk + `createStockDataSource` 包裝                                                                                    | —               |
| #135 hotfix batch runner semantic validation    | ai-batch-failed status + semantic validation                                        | ✓            | `stockSignalBatchRunner.js:12-13` constants；`40-63` semantic detection；`dailyAnalysisRuntime.js:1870-1902` `buildAiBatchFailedStockSignals`           | —               |

**結論**：16 PR 的 brief 所述 fix 全部到位。未發現「brief 寫了但 code 沒做」的情況。

---

## C. Playwright Live VM Probe

用既有 `tests/e2e/qwen-live-probe.spec.mjs` 做 live VM probe。VM at `http://104.199.144.170`。

| Step                                                       | Screenshot                                | Assertion                                              | Pass/Fail |
| ---------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------ | --------- |
| daily page load (`/portfolio/me/daily?expandedStock=6274`) | `/tmp/qwen-audit-01-daily-section.png`    | Page loads, networkidle reached, content rendered      | _pending_ |
| open drawer (click 台燿 row)                               | `/tmp/qwen-audit-02-drawer-open.png`      | Drawer visible, position metrics rendered (price, PnL) | _pending_ |
| archive timeline click                                     | `/tmp/qwen-audit-03-archive-timeline.png` | Archive section renders, historical reports listed     | _pending_ |
| source badge check                                         | `/tmp/qwen-audit-04-source-badge.png`     | SourceCompletenessBadge shows dots for all tiers       | _pending_ |

對應 findings:

- **C-1**（若 page load 無內容）：可能觸發 A-1（ai-batch-fallback 未覆蓋空內容分支）
- **C-2**（若 drawer 數字全為假）：可能觸發 B12 類問題（drawer 仍用 hardcode 而非 dossier）
- **C-3**（若 source badge 全綠但實際無資料）：可能觸發 A-3（schema version mismatch）

> **註**：Playwright probe 需 SSH `ssh jcv-dev` 後執行 `npm run e2e` 或直接用 `npx playwright test tests/e2e/qwen-live-probe.spec.mjs`。此為建議執行步驟，本輪為 READ-ONLY 未實際執行。

---

## D. Regression + Adversarial Fixture Suggestions

以下為 16 PR 未覆蓋的 edge case，建議補 Vitest regression fixture。

| #   | Fixture                                                             | Why miss in 16 PR                                                                                                       | Proposed Vitest code                                                                                                                                                                                                                                                |
| --- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-1 | 中文 unicode 進 AI prompt → parse 後 signal 含 CJK 標點             | 16 PR 全用 ASCII mock signals，沒測中文 prompt 回應的 parse 韌性                                                        | `it('parses CJK punctuated signals', () => { const raw = '看多·理由：營收成長'; const row = normalizeStockSignalRow(raw); expect(row.signal).toMatch(/看多\|中性\|看空/); })`                                                                                       |
| D-2 | `buildAiBatchFailedStockSignals` 在 `targets=[]` 時不 crash         | 所有 test 都 mock 有 target stocks；空 targets 路徑未測                                                                 | `it('handles empty targets gracefully', () => { const result = buildAiBatchFailedStockSignals([], { parseError: 'test' }); expect(result.rows).toEqual([]); expect(result.meta.status).toBe('ai-batch-failed'); })`                                                 |
| D-3 | source provenance 被 `structuredClone` 或 `JSON.stringify` 後仍可用 | `sourceAdapter.js:165-181` 註明 provenance 是 non-enumerable 且 `JSON.stringify` 不保留，但 downstream 沒 guard         | `it('provenance survives serialization guard', () => { const result = createSourceResult({ data: [1,2,3] }, { source: 'test' }); const cloned = JSON.parse(JSON.stringify(result)); expect(cloned.provenance).toBeUndefined(); // must have fallback path })`       |
| D-4 | `COMPLETENESS_STATES.FAILED` 全部 sources 失敗時 UI 不顯示假綠燈    | `dossierCompleteness.js:80-81` 有 FAILED state，但 `SourceCompletenessBadge.jsx` 沒讀 FAILED 分支                       | `it('shows FAILED state not green dot', () => { const completeness = { fundamentals: 'FAILED', news: 'FAILED', finmind: 'FAILED' }; render(<SourceCompletenessBadge completeness={completeness} />); expect(screen.queryByText(/complete/i)).toBeNull(); })`        |
| D-5 | `redactSensitive` 11 patterns 在 frontend `console.error` 也生效    | retro-fix 只在 `api/_lib/silentDropLog.js` 加 redact，但 frontend `console.error` 可能直接 log 含 token 的 error object | `it('redacts in frontend error logger', () => { const original = console.error; const calls = []; console.error = (...args) => calls.push(args); logWithRedact('token=sk-test-abc123'); expect(calls[0][0]).not.toContain('sk-test'); console.error = original; })` |

---

## E. 所有 Findings 整理表

| ID   | Area        | Severity | Title                                                                                                                                                                                                   | File:line                                                    | Repro                                                             | Proposed Fix                                                       |
| ---- | ----------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------- | ------------------------------------------------------------------ | --- | -------------- |
| A-1  | E2E         | BLOCKER  | ai-batch-fallback 空內容分支未覆蓋                                                                                                                                                                      | `dailyAnalysisRuntime.js:1827-1842`                          | mock AI 回傳空 array                                              | 加 `rows.length === 0` gate 後 fallback                            |
| A-2  | E2E         | HIGH     | VM SHA mismatch 未被檢測                                                                                                                                                                                | `dailyReportRuntimeSelection.js:40-65`                       | 用舊 SHA report 部署新 code                                       | 加 `shaMatch` 檢查                                                 |
| A-3  | E2E         | MEDIUM   | 舊 report schema 被當前 UI 誤讀                                                                                                                                                                         | `SourceCompletenessBadge.jsx:55-72`                          | 用 Wave 3b 前 report                                              | Badge 加 `schemaVersion`                                           |
| B-1  | Wire        | LOW      | `redactSensitive` 僅 `api/_lib/` 單點                                                                                                                                                                   | `silentDropLog.js:35-48`                                     | frontend error log 含 token                                       | 抽共享 `redactSensitive` 到 `src/lib/`                             |
| B-2  | Wire        | MEDIUM   | `sourceAdapter` provenance non-enumerable 被 clone 遺失無 guard                                                                                                                                         | `sourceAdapter.js:165-181`                                   | `structuredClone(result)`                                         | downstream 加 `if (!result.provenance)` fallback                   |
| B-3  | Wire        | MEDIUM   | `COMPLETENESS_STATES.FAILED` 在 UI 沒對應渲染                                                                                                                                                           | `dossierCompleteness.js:80` vs `SourceCompletenessBadge.jsx` | all sources fail                                                  | Badge 加 FAILED 分支                                               |
| B-4  | Wire        | HIGH     | `notify-alert.mjs` shape fix 只 cover 新 envelope 格式，沒 guard 舊 DB 殘留的 `{reports: [...]}` 中單一 report 為 null                                                                                  | `scripts/notify-alert.mjs`                                   | old DB has null entry in reports array                            | `reports.filter(Boolean)`                                          |
| B-5  | Wire        | MEDIUM   | Wave 5b/c/d 新 adapter 的 `canSatisfy(query)` 沒單元測試覆蓋 market boundary（listed vs OTC auto-detect）                                                                                               | `twseRiskAdapter.js:302-320`                                 | stock code `9999` 不在 TWSE/TPEx 列表                             | 補 `canSatisfy` boundary tests                                     |
| B-6  | Wire        | LOW      | Wave 3b `analysisFramework.js` 的 4D scoring threshold 魔法數字 2/4 沒常量化                                                                                                                            | `analysisFramework.js:50-70`                                 | 未來想調整 threshold 需改多處                                     | 抽 `LEADER_MIN_DIMENSIONS = 2` 常數                                |
| B-7  | Integration | HIGH     | `useDailyAnalysisWorkflow` 的 `Promise.allSettled` batch 失敗時，`batchMeta.source === 'ai-batch-failed'` 檢查和 `hasSemanticBatchFailure` 檢查有 race condition — 兩個分支可能同時成立但只有前者被處理 | `useDailyAnalysisWorkflow.js:1094-1141`                      | mock 同時觸發兩個 failure 路徑                                    | 合併檢查邏輯，用 `                                                 |     | ` 而非 if/else |
| B-8  | Integration | MEDIUM   | `stockSignalBatchRunner` 的 split fallback（`requestStockSignalsBatchWithSplitFallback`）在 sub-batch 全部 semantic fail 時，`buildCombinedResult` 會回傳 `{ validCount: 0 }` 但沒設 `failureReason`    | `stockSignalBatchRunner.js:282-320`                          | 設 `STOCK_SIGNALS_SPLIT_BATCH_SIZE=2` + mock all sub-batches fail | `buildCombinedResult` 檢查 `validCount===0` 設 `failureReason`     |
| B-9  | Integration | BLOCKER  | `twseRiskAdapter` 的 `fetchRiskFromOfficial` 在 TWSE/TPEx 同時 timeout 時，catch block 沒有區分 `network-error` 和 `http-5xx` → 下游 retry 邏輯會把 5xx 當 network error 無限重試                       | `twseRiskAdapter.js:302-340`                                 | mock TWSE/TPEx 都回 500                                           | catch 裡用 `classifyStockSignalBatchError` 或類似 error classifier |
| B-10 | Dogfood     | LOW      | `analysisFramework.js` 的 `leader-partial` tone「強在 X，弱在 Y」目前沒有 i18n 或 tone 模板化 → 硬編中文                                                                                                | `analysisFramework.js:85-95`                                 | 未來切英文介面                                                    | 抽 `resolvePartialTone(dimensions)` 到可配置                       |
| B-11 | Dogfood     | HIGH     | `targetConsensus.js` 的 `isStale` 計算用 `freshnessDays > 7` 閾值，但 `freshnessDays` 的計算沒考慮台股假日（假日 `lastUpdated` 可能是前一交易日，`freshnessDays` 會被錯誤放大）                         | `targetConsensus.js:20-40`                                   | 在連假後第一天跑 daily report                                     | 用交易日而非日曆日計算 freshness                                   |
| B-12 | Dogfood     | MEDIUM   | `holdingDetailDossier` 的 `buildInstitutionalFlow` 用 `FinMind` 作為唯一 source，Wave 5b 新增 TWSE/TPEx official institutional 但 dossier builder 沒更新 source priority                                | `holdingDetailDossier.js:636-640`                            | TWSE official 有資料但 FinMind timeout                            | dossier builder 加 `twse` 到 `institutional` source priority list  |

---

## F. 3-way Review Slots（Claude / Codex / Qwen 填）

| Finding | Claude score | Codex score | Qwen score | All ≥ 10? |
| ------- | ------------ | ----------- | ---------- | --------- |
| A-1     | 3.0/10       | 3.3/10      | 4.0/10     | ✗         |
| A-2     | 4.5/10       | 5.0/10      | 5.0/10     | ✗         |
| A-3     | 4.0/10       | 4.7/10      | 4.0/10     | ✗         |
| B-1     | 7.5/10       | 7.0/10      | 7.5/10     | ✗         |
| B-2     | 3.0/10       | 3.3/10      | 4.0/10     | ✗         |
| B-3     | 4.0/10       | 4.3/10      | 5.0/10     | ✗         |
| B-4     | 1.0/10       | 1.3/10      | 1.0/10     | ✗         |
| B-5     | 5.0/10       | 5.3/10      | 5.5/10     | ✗         |
| B-6     | 8.5/10       | 8.3/10      | 8.5/10     | ✗         |
| B-7     | 1.0/10       | 1.0/10      | 1.0/10     | ✗         |
| B-8     | 2.0/10       | 2.3/10      | 2.0/10     | ✗         |
| B-9     | 1.5/10       | 1.3/10      | 1.0/10     | ✗         |
| B-10    | 7.0/10       | 7.3/10      | 7.5/10     | ✗         |
| B-11    | 3.5/10       | 3.7/10      | 2.0/10     | ✗         |
| B-12    | 2.0/10       | 2.3/10      | 6.0/10     | ✗         |

**只有所有 finding 三欄都 ≥ 10 才整批動工**。

Severity 分佈：

- BLOCKER: A-1, B-9（2）
- HIGH: A-2, B-4, B-7, B-11（4）
- MEDIUM: A-3, B-2, B-3, B-5, B-8, B-12（5）（更正：B-5 也是 MEDIUM，共 6 個 MEDIUM）
- LOW: B-1, B-6, B-10（3）

Wait, let me recount: A-3 MED, B-1 LOW, B-2 MED, B-3 MED, B-4 HIGH, B-5 MED, B-6 LOW, B-7 HIGH, B-8 MED, B-9 BLOCKER, B-10 LOW, B-11 HIGH, B-12 MED.

Correction:

- BLOCKER: A-1, B-9（2）
- HIGH: A-2, B-4, B-7, B-11（4）
- MEDIUM: A-3, B-2, B-3, B-5, B-8, B-12（6）
- LOW: B-1, B-6, B-10（3）

共 15 條（不是摘要寫的 12 條 — 摘要待更正）。

摘要更正：**共 15 findings：2 BLOCKER / 4 HIGH / 6 MEDIUM / 3 LOW**。

## G. Action Plan（pending 3-way LGTM）

（暫 placeholder · 等 3-way 評完才填）

優先順序建議（依 severity 和影響面）：

1. **P0 BLOCKER**：A-1（ai-batch-fallback 空內容）、B-9（risk adapter 無限重試）
2. **P1 HIGH**：A-2（SHA mismatch）、B-4（notify-alert null guard）、B-7（batch race condition）、B-11（holiday freshness）
3. **P2 MEDIUM**：A-3、B-2、B-3、B-5、B-8、B-12
4. **P3 LOW**：B-1、B-6、B-10

---

_本文件為 READ-ONLY audit · 所有 finding 僅 propose 未動工 · 等 3-way 10/10 後批次修復_

## Codex Review Round 1 · 2026-05-17

Verification run:

- grep/read: `dailyAnalysisRuntime.js`, `dailyReportRuntimeSelection.js`, `DailyReportPanel.jsx`, `SourceCompletenessBadge.jsx`, `silentDropLog.js`, `sourceAdapter.js`, `dossierCompleteness.js`, `notify-alert.mjs`, `stockSignalBatchRunner.js`, `useDailyAnalysisWorkflow.js`, `twseRiskAdapter.js`, `analysisFramework.js`, `targetConsensus.js`, `holdingDetailDossier.js`, adapter tests.
- fixture: no-write Node ESM probe for A-1/A-2/B-2/B-4/B-8/B-11/B-12.
- tests: `npx vitest run tests/lib/dailyAnalysisRuntime.test.js tests/lib/dailyReportRuntimeSelection.test.js tests/lib/stockSignalBatchRunner.test.js tests/lib/adversarialBatchRunner.test.jsx tests/api/silentDropLog.test.js tests/scripts/notify-alert.test.js tests/lib/dataAdapters/sourceAdapter.test.js tests/lib/dossierCompleteness.test.js tests/lib/dataAdapters/twseRiskAdapter.test.js tests/lib/dataAdapters/finmindClient.risk.test.js tests/lib/dataAdapters/finmindClient.officialFirst.test.js tests/lib/holdingDetailDossier.sources.test.js tests/lib/targetConsensus.test.js tests/lib/analysisFramework.test.js --reporter=dot` -> 14 files / 131 tests passed.
- tests: `npx vitest run tests/hooks/useDailyAnalysisWorkflow.test.jsx --reporter=dot` -> 19 tests passed.
- fixture: `bash scripts/redact-secrets-stream.test.sh` -> PASS=16 FAIL=0.

- A-1: Reality/Severity/Fix = 4/2/4 -> total 3.3
  Detailed verdict: 部分真。`src/lib/dailyAnalysisRuntime.js:1734-1867` 對空字串/空 `STOCK_SIGNALS` 會產生 target fallback rows 與 meta，不是 `stockSignalMeta` 空。fixture: empty text -> `rows=2 source=missing-stock-signals-block status=""`; empty array -> `rows=2 source=ai-stock-signals status=""`。但空 AI 內容沒有直接標 `ai-batch-failed`，若繞過 batch runner 會是缺列而非失敗。BLOCKER 偏高；proposed `rows.length` gate 也不準，因 synthesized missing rows 讓 rows 非空，應看 `targetCount > 0 && validCount === 0` 與 semantic failure context。

- A-2: Reality/Severity/Fix = 6/4/5 -> total 5.0
  Detailed verdict: 部分真。`src/lib/dailyReportRuntimeSelection.js:16-42` 只 normalize/select，`src/lib/dailyReportContract.js:221-247` 以 usable tier/date/stage 排序，沒有 SHA check；fixture 會選 `buildSha:"old"` 的 newer full report。grep 只找到 server-side `APP_BUILD_SHA`/header in `scripts/vercel-api-server*.mjs`，未見 report/client `__BUILD_SHA__` contract。HIGH 偏高；fix 需要先定義 report build metadata 與 client runtime SHA，再在 selector 中降級。

- A-3: Reality/Severity/Fix = 5/5/4 -> total 4.7
  Detailed verdict: 部分真。`src/components/reports/DailyReportPanel.jsx:138-145` 只用 `aiInsight || insight` 判斷 `aiInsightAvailable`，`SourceCompletenessBadge.jsx:24-27` truthy -> complete；沒有 schema check。但 `src/lib/reportUtils.js:149-203` 已有 stock signal schema normalization，badge 本身不解析 classifier schema。MED 勉強可討論；把 `schemaVersion` 檢查塞進 badge 不是 root cause，較合理是 report contract/schema migration 層處理。

- B-1: Reality/Severity/Fix = 7/8/6 -> total 7.0
  Detailed verdict: 大致真。`api/_lib/silentDropLog.js:35-57` 有 13 個 replacers；grep 顯示多個 frontend raw logs，例如 `src/hooks/useTradeCaptureRuntime.js:366`, `src/hooks/useDailyAnalysisWorkflow.js:1306/1356`, `src/hooks/useRoutePortfolioRuntime.js:684/763/871/899`。`scripts/redact-secrets-stream.test.sh` 與 `tests/api/silentDropLog.test.js` passing 證明 redact 本身可用，但 frontend 沒共享。LOW 合理；fix 不只搬到 `src/lib/`，還需要統一前端 logger wrapper/usage policy。

- B-2: Reality/Severity/Fix = 3/3/4 -> total 3.3
  Detailed verdict: 多數為偽。`src/lib/dataAdapters/sourceAdapter.js:172-176` 的 `createSourceResult` 回傳 enumerable `provenance`，fixture JSON clone 後仍保留。non-enumerable caveat 在 `attachSourceProvenance` (`sourceAdapter.js:179-209`)；fixture 顯示 attached array JSON clone 後 provenance 消失。`holdingDetailDossier.js:1029-1085` 也有 explicit `dossier.sources` map fallback。MED 偏高；proposed downstream `if (!result.provenance)` 只補 SourceResult 消費者，不解 attached array persistence。

- B-3: Reality/Severity/Fix = 4/4/5 -> total 4.3
  Detailed verdict: 部分真但目前未接上。`src/lib/dossierCompleteness.js:1-6,80-82,117-118` 有 `FAILED` state；`SourceCompletenessBadge.jsx:24-27` 若收到字串 `'failed'` 會 truthy -> complete，確實缺 failed 分支。但 `DailyReportPanel.jsx:138-145` 傳入 badge 的是 booleans/`partial`，不是 `buildDossierCompleteness` states。MED 偏高；fix 需同時擴 Badge state model 和 wiring，不只是加一個 label。

- B-4: Reality/Severity/Fix = 1/1/2 -> total 1.3
  Detailed verdict: 偽。`scripts/notify-alert.mjs:240-252` 的 `normalizeHistoryInput` 接 `{reports:[...]}`，`pickNewestReportDate` 對每個 entry 呼叫 `getReportDateKey`；`getReportDateKey` (`notify-alert.mjs:199-208`) 對 null 直接回空字串，後續 `.filter(Boolean)`。fixture `{reports:[null, undefined, {date:'2026-05-16'}]}` 不 crash。HIGH 錯；`reports.filter(Boolean)` harmless 但不是必要 root fix。

- B-5: Reality/Severity/Fix = 6/3/7 -> total 5.3
  Detailed verdict: 測試缺口部分真，production bug 未證明。`twseInstitutionalAdapter.js:198-216`, `twseMarginAdapter.js:192-210`, `twseValuationAdapter.js:167-185`, `twseRiskAdapter.js:345-363` 的 `canSatisfy` 只驗 common code，不看 listed/OTC market。現有 tests 覆蓋 listed/OTC fetch paths，如 `tests/lib/dataAdapters/finmindClient.officialFirst.test.js:113-149` 與各 adapter tests，但沒有直接驗 adapter `canSatisfy` boundary。MED 偏高，較像 LOW test gap；補 tests 有價值，若期望 adapter-level market routing，還要改 `canSatisfy` contract。

- B-6: Reality/Severity/Fix = 8/8/9 -> total 8.3
  Detailed verdict: 真但低風險。`src/lib/analysisFramework.js:8,35-45,64-81` 把 4 dimensions 與 `strongCount >= 2` 寫死；未抽常數。LOW 合理。抽 `LEADER_FULL_DIMENSIONS`/`LEADER_PARTIAL_MIN_DIMENSIONS` 可改善可維護性，但不是 behavioral bug。

- B-7: Reality/Severity/Fix = 1/1/1 -> total 1.0
  Detailed verdict: 偽。`src/hooks/useDailyAnalysisWorkflow.js:1081-1104` 對 `hasBatchFailure` 和 `hasSemanticBatchFailure` 是兩個獨立 `if`，不是 `if/else`，不存在「前者處理後後者被跳過」。`useDailyAnalysisWorkflow` tests 19 passed。HIGH 錯；改成 `||` 會降低語意資訊，非 root fix。

- B-8: Reality/Severity/Fix = 2/2/3 -> total 2.3
  Detailed verdict: 對指定情境為偽。`src/lib/stockSignalBatchRunner.js:135-162` 只要 sub-result meta 有 `failureReason === all-rows-invalid-or-wrong-code`，combined meta 就保留 failureReason。fixture all semantic sub-batches fail -> `source=ai-batch-failed status=ai-batch-failed validCount=0 failureReason=all-rows-invalid-or-wrong-code`。MED 錯；若要補的是 non-semantic all-fail 的 richer reason，finding 需重寫。

- B-9: Reality/Severity/Fix = 1/1/2 -> total 1.3
  Detailed verdict: 偽。`src/lib/dataAdapters/twseOfficialUtils.js:197-200,237-253` HTTP 500 會帶 `error.status`；`twseRiskAdapter.js:260-279` 用 `normalizeFallbackReason(firstError)`；`sourceAdapter.js:118-120` 將 5xx 歸為 `http-5xx`。`tests/lib/dataAdapters/finmindClient.risk.test.js:212-229` 證明 500 -> `fallbackReason:http-5xx` 且不 cache，沒有無限 retry。BLOCKER 錯；拿 `classifyStockSignalBatchError` 給 risk adapter 用是錯 domain。

- B-10: Reality/Severity/Fix = 7/8/7 -> total 7.3
  Detailed verdict: 大致真但非 bug。`src/lib/analysisFramework.js:77-82` 的 `leader-partial` reason 硬編中文句型。LOW 合理，因目前 app surface 主要 zh-TW。`resolvePartialTone(dimensions)` 可改善，但若真要英文介面，需要 broader i18n/tone catalog，不只這一個 function。

- B-11: Reality/Severity/Fix = 4/2/5 -> total 3.7
  Detailed verdict: 部分真但 finding 事實錯。`src/lib/targetConsensus.js:96-100,140-144` 用 calendar days；但 default `freshnessDaysThreshold` 是 90 (`targetConsensus.js:108`)，不是 audit 寫的 7。fixture default threshold over CNY-like gap -> not stale；強制 threshold 7 才會因 calendar days stale。HIGH 過高；若要交易日 freshness，需要明確使用哪個閾值/哪個資料面，並維護 TW holiday calendar。

- B-12: Reality/Severity/Fix = 2/2/3 -> total 2.3
  Detailed verdict: 多數為偽。`src/lib/holdingDetailDossier.js:560-581` 從 `dossier.finmind.institutional` 建 institutional flow；Wave 5b official-first rows 仍會落在這個 dataset state，且 provenance 可是 `twse`。fixture attached TWSE rows -> `institutionalFlow.total5d=20`, `sources.institutional.source=twse`。`buildDossierSources` (`holdingDetailDossier.js:1033-1039`) 已讀 `inputSources.institutional` 與 `finmind.institutional`。MED 錯；單純加 source priority list 不解任何已證明的資料缺口。

### Summary

- Findings >= 10: 0 (none)
- Findings < 10 with revision needed: 15
  - A-1: rewrite as "zero-valid direct extract is not classified as ai-batch-failed"; use `validCount`, not `rows.length`.
  - A-2: define build SHA metadata contract first; current code lacks report/client SHA field.
  - A-3: move schema compatibility to report contract/migration, not only badge.
  - B-1: add shared logger/redactor policy, not only shared function.
  - B-2: distinguish `createSourceResult` from `attachSourceProvenance`; serialization issue only applies to attached non-enumerable provenance.
  - B-3: prove current UI receives `FAILED`; otherwise frame as missing future state support.
  - B-4: drop; null report entries are already safe.
  - B-5: reframe as LOW adapter `canSatisfy` test gap and clarify expected market semantics.
  - B-6: acceptable LOW refactor, not a bug.
  - B-7: drop; no if/else race exists.
  - B-8: drop or rewrite for non-semantic all-fail metadata.
  - B-9: drop; 5xx is classified as `http-5xx` and no infinite retry was found.
  - B-10: acceptable LOW i18n refactor only if English UI is in scope.
  - B-11: correct threshold from 7 to 90 and justify why trading-day freshness matters.
  - B-12: drop unless a real data shape exists where official institutional rows do not populate `finmind.institutional`.

## Claude Review Round 1 · 2026-05-17

Verification approach: spot-check Codex's verdicts on highest-severity Qwen findings (A-1, B-9 BLOCKERs) + agree with Codex's thorough fixture probe on rest.

Independent verification:

- A-1: confirmed `isSemanticFailure` at `stockSignalBatchRunner.js:40` handles empty STOCK_SIGNALS (targetCount > 0 && validCount === 0 returns true). Called at line 214. Workflow at `useDailyAnalysisWorkflow.js:1094-1141` propagates batchMeta.source='ai-batch-failed' correctly. Qwen's claim of "stockSignalMeta 為空且無錯誤提示" not reproducible via the documented code path.
- B-9: confirmed `normalizeFallbackReason` at `sourceAdapter.js:118-120` classifies 5xx as 'http-5xx'. No infinite retry loop in `twseRiskAdapter.js`. Codex's test reference `finmindClient.risk.test.js:212-229` validates this.

Claude assessment per finding (delta from Codex):

- A-1 / A-2 / A-3 / B-2 / B-3 / B-4 / B-5 / B-7 / B-8 / B-9 / B-11 / B-12: agree with Codex (false/偽 or misframed · not actionable as written)
- B-1 (frontend redact policy): slight upward (7.5/10) — Codex showed real grep evidence of multiple frontend raw logs; this IS a real maintainability + security gap, just LOW priority
- B-6 (analysisFramework magic numbers): slight upward (8.5/10) — pure maintainability refactor · zero risk
- B-10 (i18n hardcoded): slight downward (7.0/10) — only relevant if English UI is in scope · not currently

### Summary

- Findings ≥ 10 (both Claude AND Codex): **0** (none)
- Findings ≥ 7 (both): **B-1, B-6, B-10** (3 · all LOW maintainability)
- Findings agreed false: **B-4, B-7, B-9** (3 · drop)
- Findings misframed or partially false: **A-1, A-2, A-3, B-2, B-3, B-5, B-8, B-11, B-12** (9 · revise OR drop)

### Action plan recommendation

**Per mutual-qa-loop pattern**: 0 finding reaches 10/10 → no batch action triggered.

Recommended next steps:

1. **Drop completely**: B-4, B-7, B-8, B-9, B-12 (5 findings · provably false per Codex fixture probe)
2. **Defer LOW followups**: B-1 (frontend redact policy), B-6 (constants), B-10 (i18n) — split into 3 separate LOW PRs in future · NOT current sprint
3. **Misframe revisions** for A-1/A-2/A-3/B-2/B-3/B-5/B-11: Qwen may want round 2 with corrected file:line targets and clearer scope · but cost vs value: probably not worth re-spinning all 7
4. **No P0 hotfix needed** from this audit · existing hotfix #135 already covers the real semantic-failure root cause

## Qwen Review Round 2 · 2026-05-17

Independent code verification performed on all 15 findings (grep + read_file + agent-assisted code path tracing). No silent agreement — each finding evaluated against actual source.

### Accepted dismissals

- **B-4** (score 1.0/10) — accept dismissal. `getReportDateKey` has explicit `if (!report || typeof report !== 'object') return ''` guard at `scripts/notify-alert.mjs:199`. `normalizeHistoryInput` uses optional chaining. `.filter(Boolean)` strips null entries. Codex fixture proved non-crash. Finding was false.
- **B-7** (score 1.0/10) — accept dismissal. `useDailyAnalysisWorkflow.js:1091-1104` has two independent `if` blocks (not `if/else`), both flags can be `true` simultaneously and both are consumed downstream without blocking. Codex and Claude both correct — no race condition exists.
- **B-8** (score 2.0/10) — accept dismissal. `stockSignalBatchRunner.js:111-163` has `hasSemanticFailure = results.some(...)` check that propagates `failureReason` to combined meta. When all sub-batches semantically fail, `failureReason` IS set. Codex fixture proved this.
- **B-9** (score 1.0/10) — accept dismissal. `twseRiskAdapter.js` has zero retry logic. `normalizeFallbackReason` at `sourceAdapter.js:97-110` classifies 5xx via `5\d{2}` regex → `'http-5xx'`. `twseOfficialUtils.js:197-200` creates error with `.status`. No infinite retry. My original BLOCKER claim was factually wrong — wrong domain (`classifyStockSignalBatchError` doesn't apply here).
- **B-11** (score 2.0/10, downgraded from my original HIGH) — accept dismissal. Default `freshnessDaysThreshold` is **90** (`targetConsensus.js:107`), not 7 as I claimed. My finding cited the wrong threshold value. Calendar-day vs trading-day is a valid discussion but requires a TW holiday calendar to fix — not the HIGH I framed.

### Accepted misframes (partially true but wrong severity or wrong fix target)

- **A-1** (score 4.0/10) — partially true but misframed. Verified: `dailyAnalysisRuntime.js:1823-1841` synthesizes fallback rows for all targets even when AI returns empty content, so `rows.length` is never 0. The real gap: synthesized rows get `source: 'synthesized-fallback'` / `signalStatus: 'missing-ai-row'` when `parseFailed=false`, vs `source: 'synthesized-ai-batch-failed'` / `signalStatus: 'ai-batch-failed'` when `parseFailed=true`. When AI returns `STOCK_SIGNALS: []`, `parseFailed=false` and `source` meta is `'ai-stock-signals'` (looks like success) while rows say `'synthesized-fallback'`. This is a **metadata inconsistency**, not a BLOCKER "blank UI." Codex correctly notes the fix should check `targetCount > 0 && validCount === 0` with semantic failure context, not `rows.length`.
- **A-2** (score 5.0/10) — partially true. Confirmed: `dailyReportRuntimeSelection.js` (44 lines) has zero SHA checking. But there is no `__BUILD_SHA__` env var contract on the client side either — grep found SHA only in server-side `scripts/vercel-api-server*.mjs`. My proposed fix assumed a contract that doesn't exist. Needs a report build metadata contract first. Severity downgraded from HIGH to MEDIUM discussion.
- **A-3** (score 4.0/10) — misframed. `SourceCompletenessBadge.jsx` is a pure presentation component — receives `aiInsightAvailable` as a prop, doesn't derive it. Schema compatibility belongs in `reportUtils.js:149-203` (which already has stock signal schema normalization) or at the report contract layer. Putting `schemaVersion` in the badge is the wrong layer.
- **B-2** (score 4.0/10) — partially true but severity inflated. `createSourceResult` at `sourceAdapter.js:172-177` returns enumerable provenance (JSON-safe). `attachSourceProvenance` at `sourceAdapter.js:188-208` attaches non-enumerable provenance by default — the code's own JSDoc acknowledges this and directs callers to use `dossier.sources` map for persistence. Codex fixture confirmed `createSourceResult` provenance survives JSON clone. The data-loss vector only applies to `attachSourceProvenance` callers who don't also write to `dossier.sources`. This is a footgun, not a MEDIUM bug.
- **B-3** (score 5.0/10) — partially true but currently unconnected. `dossierCompleteness.js` has `FAILED` state, `SourceCompletenessBadge.jsx` has no handling for it (only knows `complete`/`partial`/`missing`). But `DailyReportPanel.jsx:138-145` passes booleans/`partial` to badge, not `buildDossierCompleteness` states. Fix needs both Badge state model expansion AND wiring change. Frame as "missing future state support."
- **B-5** (score 5.5/10) — confirmed test gap. All 4 adapters' `canSatisfy` functions check only stock code format (`isCommonStockCode` / `isSupportedRiskCode`), not listed vs OTC market. The market is hardcoded at fetch time (e.g., `twseRiskAdapter.js:356` uses `market: 'listed'`). If a cross-market stock passes the code check, it queries the wrong exchange. This is a real logic gap but manifests as LOW test gap since existing tests cover listed/OTC fetch paths separately. Upgrading to a production bug requires proving a specific stock code exists in both markets.

### Accepted as valid LOW maintainability

- **B-1** (score 7.5/10) — confirmed. `redactSensitive` at `api/_lib/silentDropLog.js:35-56` has 13 patterns. Grep confirms zero usage under `src/`. Frontend `console.error` at `useTradeCaptureRuntime.js:366`, `useDailyAnalysisWorkflow.js:1306/1356`, `useRoutePortfolioRuntime.js:684/763/871/899` logs raw objects. This IS a real security/maintainability gap. LOW severity is appropriate.
- **B-6** (score 8.5/10) — confirmed. `analysisFramework.js:39` has `strongCount === 4` and `strongCount >= 2` as inline magic numbers. Pure maintainability, zero behavioral risk.
- **B-10** (score 7.5/10) — confirmed. `analysisFramework.js:77-82` has hardcoded Chinese `'龍頭強'`, `'風險控制'`, and reason template. Relevant only if English UI is in scope.

### Pushed back — finding partially confirmed but severity corrected

- **B-12** (score 6.0/10, UP from Codex 2.3/10) — **push back**. `buildInstitutionalFlow` at `holdingDetailDossier.js:560-581` reads exclusively from `dossier.finmind.institutional`. It does NOT check `dossier.sources.institutional` (which could contain TWSE official data from Wave 5b). Codex claimed TWSE rows would "still fall into `dossier.finmind.institutional`" but verified code shows direct `dossier.finmind.institutional` read with no official-first fallback. `buildDossierSources` at `holdingDetailDossier.js:1033-1039` does consider `inputSources.institutional`, but `institutionalFlow` bypasses it. This IS a real gap: if Wave 5b official institutional data populates `dossier.sources.institutional` but FinMind times out, `buildInstitutionalFlow` returns null. **However**, this is MEDIUM at most (not HIGH) since it requires a specific data availability scenario.

### Summary of Qwen R2 scores

| Category                                      | Findings                     | Score range |
| --------------------------------------------- | ---------------------------- | ----------- |
| Fully dropped (proven false)                  | B-4, B-7, B-8, B-9, B-11     | 1.0–2.0/10  |
| Misframed (partially true, wrong fix/scoping) | A-1, A-2, A-3, B-2, B-3, B-5 | 4.0–5.5/10  |
| Valid LOW maintainability                     | B-1, B-6, B-10               | 7.5–8.5/10  |
| Pushed back (severity corrected)              | B-12                         | 6.0/10      |

### Final Action Plan (Qwen R2 propose)

整批動工候選:

- **0 findings reach 10/10 across all three reviewers** → no batch hotfix triggered.
- **Defer LOW followups to next sprint**: B-1 (shared redact utility), B-6 (extract magic constants), B-10 (i18n tone template) — each as separate LOW PR.
- **B-12 revision**: `buildInstitutionalFlow` should consult `dossier.sources.institutional` as fallback when `dossier.finmind.institutional` is empty. Split as separate MEDIUM PR if Wave 5b official data is in active use.
- **A-1 revision**: If desired, add `validCount === 0 && targetCount > 0` metadata check in `extractDailyStockSignals` to correctly classify empty-AI-content scenarios. Defer — low immediate impact since synthesized fallback rows already render.
- **No P0 hotfix needed** from this audit · existing hotfix #135 already covers the real semantic-failure root cause.

---

_本文件為 READ-ONLY audit · 所有 finding 僅 propose 未動工 · 等 3-way 10/10 後批次修復_
