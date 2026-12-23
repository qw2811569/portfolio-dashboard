# Pages · Page-first architecture canonical

**Owner**: Claude × Codex mutual QA (initial · 2026-05-30 · audit trail in `.tmp/arch-audit/`)
**Status**: ✅ active · canonical source-of-truth · supersedes ad-hoc decision lookup
**Source of decisions**: `docs/decisions/index.md` (this doc only mirrors invariants)

---

## How to use this doc

**Before touching any page** (code / spec / charter):

1. Open this doc, find the page section.
2. Read the `Must read before touching` table.
3. For each row, open the linked decision and confirm your change does NOT violate the `Non-negotiable behavior`.
4. If your change violates an invariant, you MUST write a new decision doc that supersedes the old one (don't just override in code).

**Code anchors (push mechanism)**: each key Panel component and its canonical workflow hook has a `// @arch-decisions:` comment header listing this surface's decisions. Read those FIRST when you open the file.

---

## TL;DR 30-second invariants (must hold across ALL pages)

1. **產品本質**: 用戶開頁就看到結果 · 不是工具列點按鈕。
2. **觸發模型**: auto path (cron + mount probe + auto-retry) = 主流 · manual button = 逃生口 · 任何 manual-only optimization 預設低優先。
3. **State component 互不跨 mount** (Daily 三 state) · 個股拆解只在 READY 顯示 ai rows (validCount > 0) · summary/T0 不能輸出正式 PDF。
4. **資料層**: GCS primary (22 keyspace) · Vercel Blob shadow read · localStorage 用戶私資料 · 不直 import `@vercel/blob` (走 `api/_lib/*-store.js`)。
5. **VM 雙對稱**: bigstock + jcv-dev 各跑全套 · 20 systemd timer units per VM（source of truth `deploy/install-cron-systemd.sh`）· webhook auto-deploy with blocksDeploy gate。
6. **AI**: Claude Opus 4.8 via Anthropic · no Sonnet/Haiku model fallback · 4 analysis calls (blind / main / signals-repair / fallback-brain) · main is streaming · others auxiliary。
7. **Events**: 由知識庫 + 收盤價自動驗證 · 不要求用戶手動復盤先才能用 Daily / News / Holdings。
8. **Naming**: 「持倉看板」(產品) 或 「Agent Bridge」(LLM 面板) · 禁用 dashboard 單字。
9. **AppShell vs route-shell state ownership**: route-shell 是 "limited" migration · canonical state owner 是 AppShell · route hooks 預設 read-only · trade route 例外 (live-write · 仍 open question per NOW.md)。Touching write paths (setState / store mutation / API write) 必引 `2026-04-18-appshell-state-ownership` + `2026-05-03-state-ownership`。
10. **Decision governance**: decisions 分 `active` / `superseded` / `open-question`。Superseded decision 不能引為 current truth (per `2026-05-03-code-rules-governance` 14-day window)。Open questions (per NOW.md Open Questions section) 是 user 拍板等級 · LLM 不能自決。
11. **Charter proof-of-alignment**: 開 charter / PR brief 必明列「touched page → P0 decisions surfaced (from `@arch-decisions:` anchor) → 每條 alignment sentence」。沒 list 出來 = 預設沒讀。Manual claim 不算。

---

## 1. Daily surface · 收盤分析

**Touch anchors**:

- `src/components/AppPanels.jsx`
- `src/hooks/usePortfolioPanelsContextComposer.js`
- `src/hooks/useDailyAnalysisWorkflow.js`
- `src/components/reports/Daily*`
- `src/components/reports/DailyReport*`
- `src/components/reports/StockBreakdownSection.jsx`
- `src/components/reports/MorningNoteSection.jsx`
- `src/lib/dailyAnalysisRuntime.js`
- `src/lib/dailyReportContract.js`
- `src/lib/dailyReportComposer.js`
- `src/lib/dailyReportRuntimeSelection.js`
- `api/analyze.js`, `api/_lib/ai-provider.js`
- storage keys: `analysis-history/*`, `morning-note/*`

**Product promise**: 用戶開頁看到當日可用收盤分析 (T0 或 T1) · auto path 主流 · manual rerun 是逃生口。

**Must read before touching**:

| Decision                                             | Tier | Applies when                        | Non-negotiable behavior                                                                                                                 |
| ---------------------------------------------------- | ---: | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `2026-04-11-staged-daily-analysis`                   |   P0 | trigger / rerun / mount / freshness | T0 → T1 由 cooldown-gated panel mount probe + `jcv-confirm-daily-report` cron 自動升級 · **manual button 是 escape hatch · 不是主路徑** |
| `2026-05-13-daily-analysis-state-contract`           |   P0 | state / PDF / usable report         | WAITING / PARTIAL / READY 5 種狀態矩陣 · summary/T0 禁正式 PDF                                                                          |
| `2026-05-29-state-component-isolation`               |   P0 | state component mount               | DailyWaitingState/DailyPartialState/DailyReadyState 互不跨 mount · partial-blocked 走 PartialState 不裝 ReadyState                      |
| `2026-05-29-row-kind-required`                       |   P0 | stock rows / signal rendering       | READY `acceptedRowKinds=['ai']` 且 `validCount>0` · PARTIAL 允 ai+fallback 但標「補資料中」                                             |
| `2026-05-29-pre-market-keeps-yesterday`              |   P0 | pre-market / morning note           | 09:00 TPE 前 DailyWaitingState 直接 render MorningNoteSection + 昨日 daily report                                                       |
| `2026-05-29-failed-report-tag-not-drop`              |   P1 | failed report archive               | failed report 加 `_diagnosticOnly: true` tag · 不從 history drop · UI 預設過濾 · toggle 可看                                            |
| `2026-05-14-daily-pdf-error-reasons`                 |   P1 | PDF export                          | full-only · 4 reason resolver · 不顯假訊息                                                                                              |
| `2026-05-20-conviction-tier-three-state-contract`    |   P1 | conviction UI                       | tri-state (Absent / measured-ok / measured-failed) · Absent ≠ measured-ok                                                               |
| `2026-05-01-events-auto-validated-not-user-reviewed` |   P1 | event dependency                    | Daily 不要求用戶 manual validation 先完成                                                                                               |

**Common failure mode**:

- 「優化 manual rerun」without explaining why auto-confirm probe is unaffected → 可能 mis-scoped。Manual-only optimization 要 charter brief 明確證明改善 panel mount auto path OR cron promote path OR normal page-open。否則低優先。

**Verification hints**:

- Test rerun trigger: open page after market close + before today report exists → T0 produced
- Test T1 promote: data 補齊後 reopen panel → cooldown gate 過 → T0 → T1 auto
- Test PARTIAL: `validCount === 0` → stock breakdown 不 mount → empty state
- Test READY: `validCount > 0` + `aiInsight` 非空 → full report + PDF enabled

---

## 2. Dashboard surface · 持倉看板 (多組合切換 + holdings dossier)

**Touch anchors**:

- `src/components/AppPanels.jsx`
- `src/hooks/usePortfolioPanelsContextComposer.js`
- `src/components/overview/DashboardPanel.jsx`
- `src/components/accuracy/*`

**Product promise**: 用戶看多 portfolio 切換 + 持倉 dossier + accuracy gate · 主入口頁。

**Must read before touching**:

| Decision                                         |                Tier | Non-negotiable behavior                                                                          |
| ------------------------------------------------ | ------------------: | ------------------------------------------------------------------------------------------------ |
| `2026-04-28-dashboard-redesign`                  | P0 (🟡 草案 status) | Round 1-20 multi-LLM 研究結論 · inside-out from HoldingDossier / AccuracyGate / OperatingContext |
| `2026-05-07-v2-watermark-zh-localized`           |                  P0 | watermark 用「持倉看板」中文 · supersede mockup PORTFOLIO                                        |
| `2026-05-07-v2-accuracy-gate-display-confidence` |                  P0 | confidence chip 用 tier 78/86/92 · NOT raw model confidence (logprob)                            |
| `2026-04-16-naming-portfolio-vs-agent-bridge`    |                  P0 | 不用 dashboard 單字 · 用「持倉看板」                                                             |
| `2026-04-24-mobile-sticky-policy`                |                  P1 | mobile ≤768px 只 app-shell sticky                                                                |
| `2026-04-26-motion-relax`                        |                  P1 | 動畫 OK if serves 易讀性 · `prefers-reduced-motion` 仍尊重                                       |

**Common failure mode**: 把 raw model confidence 直接顯示 (應走 tier 映射)。把 mockup 「PORTFOLIO」字面複製 (應用中文)。

---

## 3. Events surface · 催化驗證

**Touch anchors**:

- `src/components/AppPanels.jsx`
- `src/hooks/usePortfolioPanelsContextComposer.js`
- `src/components/events/*`
- `api/events*`, `api/_lib/events*`

**Product promise**: 用戶看事件 lifecycle · 漲跌驗證自動 · 不要求用戶手動復盤。

**Must read before touching**:

| Decision                                             | Tier | Non-negotiable behavior                                      |
| ---------------------------------------------------- | ---: | ------------------------------------------------------------ |
| `2026-05-01-events-auto-validated-not-user-reviewed` |   P0 | 事件漲跌由知識庫 + 收盤價 lifecycle 自動驗證 · UI 不阻塞用戶 |
| `2026-04-15-news-vs-events-separation`               |   P0 | discriminator 用 `recordType` (不用 `type` 避衝突)           |

**Common failure mode**: 要求用戶在 Events 復盤後才開放 Daily/News/Holdings → 違反 P0。

---

## 4. Holdings surface · 持倉清單

**Touch anchors**:

- `src/components/AppPanels.jsx`
- `src/hooks/usePortfolioPanelsContextComposer.js`
- `src/components/holdings/*`

**Product promise**: 個股持倉清單 + 篩選 + detail pane (R141b/c 拆解 pending)。

**Must read before touching**:

| Decision                          | Tier | Non-negotiable behavior                                                                                        |
| --------------------------------- | ---: | -------------------------------------------------------------------------------------------------------------- |
| `2026-04-24-mobile-sticky-policy` |   P1 | mobile only app-shell sticky · panel 預設隨滾動                                                                |
| **R141 open question**            |   P0 | multi-level filter + detail pane 4th time slipped · 必拆 R141b filter / R141c pane (per NOW.md Open Questions) |

---

## 5. Log surface · 交易日誌

**Touch anchors**: `src/components/AppPanels.jsx`, `src/hooks/usePortfolioPanelsContextComposer.js`, `src/components/log/LogPanel.jsx`

**Product promise**: 交易紀錄歷史 view。

**Must read before touching**: 無 specific decisions · 走 cross-cutting (TL;DR invariants)。

---

## 6. News surface · 情報脈絡

**Touch anchors**:

- `src/components/AppPanels.jsx`
- `src/hooks/usePortfolioPanelsContextComposer.js`
- `src/components/news/*`
- `api/news-feed.js`, `api/cron/collect-news.js`

**Product promise**: 用戶看新聞流 · Google News RSS 每日 cron 蒐集 · 不是 events (預測+復盤)。

**Must read before touching**:

| Decision                               | Tier | Non-negotiable behavior                                                          |
| -------------------------------------- | ---: | -------------------------------------------------------------------------------- |
| `2026-04-15-news-vs-events-separation` |   P0 | News 純資訊無方向 · discriminator 用 `recordType`                                |
| Google News RSS pipeline               |   P1 | per `project_google_news_rss` memory · 透過 `jcv-collect-news` cron · GCS bucket |

---

## 7. Overview surface · 全組合總覽

**Touch anchors**: `src/components/AppPanels.jsx`, `src/hooks/usePortfolioPanelsContextComposer.js`, `src/components/overview/OverviewPanel.jsx`

**Product promise**: 跨 portfolio 觀察。

**Must read before touching**: 走 cross-cutting · 個別 decision pending。

---

## 8. Chips surface · 籌碼

**Touch anchors**:

- `src/components/AppPanels.jsx`
- `src/hooks/usePortfolioPanelsContextComposer.js`
- `src/components/chips/*`
- `src/hooks/api/useChipsOverview.js`
- `api/chips-overview.js`

**Product promise**: 只呈現可驗證的市場／持倉籌碼資料；缺資料時明示 unavailable，不以示意數字代替 production truth。

**Must read before touching**:

| Decision                                | Tier | Non-negotiable behavior                                               |
| --------------------------------------- | ---: | --------------------------------------------------------------------- |
| Chips design lock / provenance contract |   P0 | section order 不可重排；live / LKG / unavailable / demo tier 不得混用 |
| resolved trading day contract           |   P0 | 顯示 resolver 決定的交易日與 fallback，不能用 client 今日日期冒充     |
| verified sector-flow gate               |   P0 | 無可驗證來源、日期或數值時，不延伸方向性持倉結論                      |

---

## 9. Trade surface · 上傳成交

**Touch anchors**: `src/components/AppPanels.jsx`, `src/hooks/usePortfolioPanelsContextComposer.js`, `src/hooks/useTradeCaptureRuntime.js`, `src/components/trade/*`

**Product promise**: 用戶上傳成交資料。

**Must read before touching**:

- Trade writes 必須走 canonical runtime actions；不得另建平行 local-storage mutation lane。

---

## 10. Watchlist surface · 觀察清單

**Touch anchors**: `src/components/AppPanels.jsx`, `src/hooks/usePortfolioPanelsContextComposer.js`, `src/components/watchlist/*`

**Product promise**: 非持倉的觀察名單。

**Must read before touching**: 走 cross-cutting。

---

## Cross-page decisions (apply to multiple pages)

These apply across the app · referenced from page sections above where relevant:

### Architecture / runtime

- `2026-04-25-vercel-full-decoupling` — 全 VM + GCS 取代 Vercel
- `2026-04-18-appshell-state-ownership` — AppShell state owner map
- `2026-05-14-snapshot-checkpoint-fallback` — ENOENT/corrupt 走 server synthesis · holdings 空 loud-fail

### Data pipeline

- `2026-05-11-shareholding-source-twse-direct` — TWSE direct · FinMind fallback (rollback flag `VITE_SHAREHOLDING_SOURCE=finmind-only`)

### Ops

- `2026-05-14-ops-deep-scan-report-only`, `2026-05-14-webhook-blocks-deploy-gate`, `2026-05-14-auto-loop-deprecated`

### Code governance

- `2026-05-03-code-rules-governance` — charter rule 修改 14 天 window · escape hatch syntax
- `2026-05-03-stop-rule` — 4 PAUSE trigger
- `2026-05-03-state-ownership` — useState/useContext/store matrix
- `2026-05-03-typecheck-strategy` — Tier 1/2/3
- `2026-05-03-error-handling` — `errorTypes.js` 4 subclass · `logger` 不 `console.error`

### Storage

- `feedback_storage_adapter_not_vercel_blob` — 走 `api/_lib/*-store.js` · 不直 import `@vercel/blob`

---

## Decision aliases (keyword bridge · 防 retrieval direction wrong)

Future Claude 開 charter 時 query 可能用 user-facing 字眼 (e.g. "manual rerun") 而非 decision slug ("staged-daily-analysis")。每 P0 decision 列 5-10 search aliases · grep 命中即定位 decision。

| Decision                                             | Aliases (grep keywords)                                                                                                        |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `2026-04-11-staged-daily-analysis`                   | manual rerun · skip blind · T0/T1 · mount probe · auto confirm · auto-confirm · staged · 收盤快版 · 資料確認版 · cooldown gate |
| `2026-05-13-daily-analysis-state-contract`           | state contract · WAITING · PARTIAL · READY · FAILED · 狀態矩陣 · usable report · validCount · summary PDF · quick PDF          |
| `2026-05-29-state-component-isolation`               | state component · cross mount · DailyWaitingState · DailyPartialState · DailyReadyState · partial-blocked · isolation          |
| `2026-05-29-row-kind-required`                       | rowKind · acceptedRowKinds · fallback row · stock breakdown · validCount=0 · empty state                                       |
| `2026-05-29-pre-market-keeps-yesterday`              | pre-market · 09:00 · morning note · yesterday report · MorningNoteSection · 開盤前                                             |
| `2026-05-29-failed-report-tag-not-drop`              | failed report · \_diagnosticOnly · archive toggle · diagnostic · history filter · failed history                               |
| `2026-05-14-daily-pdf-error-reasons`                 | PDF · full-only · summary PDF · quick PDF · PDF error · benchmark gate · print payload                                         |
| `2026-04-28-dashboard-redesign`                      | dashboard · redesign · HoldingDossier · AccuracyGate · OperatingContext · inside-out                                           |
| `2026-04-25-vercel-full-decoupling`                  | Vercel · VM · GCS · single-cloud · sovereignty · decoupling · 全棄 Vercel                                                      |
| `2026-05-01-events-auto-validated-not-user-reviewed` | events · catalyst · 復盤 · auto-validate · 手動驗證 · lifecycle                                                                |
| `2026-04-18-appshell-state-ownership`                | AppShell · state owner · state ownership · write path · mutation · canonical state                                             |
| `2026-04-15-news-vs-events-separation`               | News · Events · recordType · type · discriminator · 分離                                                                       |
| `2026-04-16-naming-portfolio-vs-agent-bridge`        | dashboard · 持倉看板 · Agent Bridge · naming · portfolio                                                                       |
| `2026-05-07-v2-watermark-zh-localized`               | watermark · 浮水印 · PORTFOLIO · 持倉看板 · mockup · zh-localized · 文字 transform · text-transform                            |
| `2026-05-07-v2-accuracy-gate-display-confidence`     | confidence · accuracy gate · tier · 78/86/92 · logprob · raw model confidence · chip                                           |
| `2026-03-25-targets-freshness`                       | target price · 目標價 · freshness · stale · 7 day · 30 day · fundamentals · entry.updatedAt                                    |
| `2026-04-16-target-price-scraping-source`            | target price · per-firm · 個別券商 · scraping · aggregate · cnyes · cmoney · blocked · 多券商                                  |
| `2026-04-16-cmoney-notes-as-phase3`                  | cmoney · notes · tag 78570 · phase 3 · 三方 · 多券商 · aggregate fallback · 券商研究                                           |
| `2026-05-03-state-ownership`                         | state ownership · useState · useContext · store · zustand · mixed state · canonical state · ownership matrix                   |
| `2026-05-03-code-rules-governance`                   | code rules · governance · 14 day window · escape hatch · decision rights · charter modification                                |
| `R141-open-question` (Holdings)                      | filter · 多層次篩選 · detail pane · individual stock detail · R141 · slipped · open question                                   |

**新加 P0 decision 必加 5-10 aliases**。Cover user-facing terms + technical slug + Chinese keyword。
**Aliases completeness gate**: 每 P0 decision (any page) 必須在此 table · 漏 = update protocol step 3 漏。

---

## Evidence map (每 invariant 怎麼證 · 防 review 只勾選不驗)

Per invariant · 列 minimum verification evidence path:

### Daily P0 invariants

- T0→T1 auto upgrade: `tests/hooks/useDailyAnalysisWorkflow.test.jsx` (cooldown probe) + `tests/components/DailyReportPanel.test.jsx` (live mount path)
- Daily aria-live contract: `tests/e2e/dailyLiveRegion.spec.mjs` mounts `AppShellFrame -> AppPanels -> DailyReportPanel`
- State component isolation: `tests/components/dailyReportPanel.accuracyGate.test.jsx:73` + `tests/components/DailyReadyMetaDisclosure.test.jsx`
- rowKind enforcement: `tests/lib/dailyReportContract.test.js` (inferRowKind) + `tests/components/StockBreakdownSection.test.jsx` (acceptedRowKinds gate)
- Pre-market guard: `tests/components/DailyWaitingState.test.jsx` (morningNote render) + `tests/scripts/deep-scan.test.js` (pre-market info-level)
- Failed report tag: `tests/lib/dailyReportContract.test.js` (isDiagnosticDailyReport) + `tests/components/DailyReportPanel.test.jsx:242` (toggle)
- PDF full-only: `tests/components/dailyPdfExportButton.test.jsx` + state contract §9 UI matrix (READY only)

### Dashboard P0 invariants

- Watermark zh: `tests/components/watermark.test.jsx` + `git grep -E "PORTFOLIO" src/components/` should return 0 outside test fixtures
- No fixed confidence percentage or judgement sentence, and generated text carries its own date: `tests/components/dashboardHonestText.test.jsx` (DASHBOARD LOCK 契約 11)
- Naming (no `dashboard` user-facing label): inspect `src/components/` for visible copy; Agent Bridge / 持倉看板 only

### Events P0 invariants

- Auto-validation (no manual review block): `tests/hooks/useEvent*` + `tests/lib/eventValidation*` should show auto-validate path; UI flow should NOT block Daily / News / Holdings on manual event review
- News vs Events discriminator: `tests/lib/recordType*` + `git grep -nE "recordType" src/ api/` should consistently use `recordType` (NOT `type`)

### Research P0 invariants

- Targets freshness 7/30 day: `tests/lib/targets-freshness.test.js` + `src/lib/targetsFreshness.js`
- Target price aggregate fallback (NOT per-firm): `tests/api/targetPrices*` + check `api/target-prices.js` for aggregate-fallback path
- CMoney Phase 3: `tests/api/cmoney-notes.test.js` + `api/cmoney-notes.js` tag 78570 path

### Daily auxiliary invariants

- Accuracy-debrief audit (citation compliance): `src/hooks/useDailyAnalysisWorkflow.js:1203` builds debrief context + `:1612-1615` audit compliance · `src/lib/dailyAnalysisRuntime.js:1940-1954` inject debrief · `:1990-1991` demands citation · `:2302-2307` persists audit
- Learning loop (knowledgeEvolution): `src/lib/knowledgeEvolutionRuntime.js` + `tests/lib/knowledgeEvolution*`

### Cross-page P0 invariants

- AppShell state ownership: `tests/hooks/useRoute*Page.test.jsx` (write blocked warnings) + `git grep -nE "\\[route-shell\\] write blocked" src/`
- Vercel decoupling (allowlist · NOT bare grep):
  - `src/` zero `@vercel/blob` imports: `git grep -nlE "from ['\"]\\@vercel/blob['\"]" src/` should return 0
  - `api/` only adapter allowlist: `git grep -nlE "from ['\"]\\@vercel/blob['\"]" api/` should ONLY match `api/_lib/*-store.js` (storage adapter layer)
- Storage adapter (no direct Blob/GCS): `git grep -nlE "createCloudStorage|createHybridStore" src/` should return 0 in src/ (only api/)

**新加 P0 decision 必加 evidence path**。Test file · script · grep command (with allowlist if needed) · or manual verification step。
**Evidence completeness gate**: 每 P0 invariant 必須有 verification path · 漏 = update protocol step 4 漏。

---

## Update protocol

When you ship a new decision in `docs/decisions/`:

1. Decide which page(s) it touches.
2. Add a row to that page's `Must read before touching` table here.
3. **Add 5-10 search aliases** to `Decision aliases` section (user-facing keywords + Chinese terms). Must pass **aliases completeness gate** (every P0 / open-question / cross-page decision must appear in alias table).
4. **Add evidence path** to `Evidence map` section (test file / script / grep command). Must pass **evidence completeness gate** (every P0 invariant has a verification path · with allowlist if needed).
5. If it changes a cross-page invariant, update TL;DR (11 條 list) or `Cross-page decisions` section.
6. If it supersedes an old decision · mark the old row with `(SUPERSEDED · use X instead)` and link · don't delete. Move 舊 decision 到 evidence map「historical · do not engineer for」section if relevant.
7. Update code anchor `// @arch-decisions:` in the relevant `useRoute*Page.js` (use full decision id slug · e.g. `2026-04-11-staged-daily-analysis`) if the touch glob owns the file.
8. If decision applies to a HIGH-RISK file (not just route hook · e.g. `DailyReadyState.jsx` / `StockBreakdownSection.jsx` / `api/analyze.js`), add local anchor there too with `HIGH-RISK SURFACE:` 1-line warning.

---

## Audit trail

Original arch audit + Codex methodology discussion: `.tmp/arch-audit/` (not committed · local).
Phase 1-3 PR alignment self-assessment + Claude forget root cause analysis: `.tmp/arch-audit/claude-arch-draft.md`.

For future arch evolutions (after this initial ship), follow `docs/decisions/2026-05-03-code-rules-governance.md` 14-day review window.
