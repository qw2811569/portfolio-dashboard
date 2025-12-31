# 持倉看板 · 架構與功能 · Design Handoff

**Date**: 2026-04-30
**Source**: commit `e7505ac` (R32 closure + webhook fix era)
**Audience**: Claude Design（拿這份做版面 / 重設計視覺，**不重設行為**）
**Method**: Claude+Codex 雙人 mutual QA · Round 1-2 · trail in `.tmp/design-handoff/handoff-shared.md`

---

## ⚠️ 本檔範圍（per 用戶明示）

本檔只定義 **information architecture + content fields + states + interactions**。視覺系統由 Claude Design 另定 · 設計師看 [`docs/research/dashboard-redesign/INDEX.md`](../research/dashboard-redesign/INDEX.md) 拿視覺 ref（25 份 reference + 29 個 pattern + Round 1-20 multi-LLM 研究）。

## ⚠️ Production runtime 真相

- **Production stable**：`src/main.jsx → src/App.jsx`（單 SPA shell · tab 切換驅動）
- **Canonical wiring**：`useAppRuntime → AppShellFrame → PortfolioPanelsProvider → AppPanels`
- #869 已退休平行 route family；本檔各節是「概念 surface」，實際畫面切換與資料接線以 AppShell + tab key 為準

## ⚠️ v2 visual navigation 真相（2026-04-30 Codex landing）

- **Primary nav 視覺層級**：`首頁 / 持倉 / 收盤 / 研究 / 情報 / 上傳 / 日誌`
- **Backstage**：`/overview` 保留為後台 / 管理視角，不放 primary nav
- **Roll-up**：`watchlist` + `events` 功能仍在 live panels，但在 primary nav 視覺上歸到 `情報`
- **不要混淆**：本檔保留 conceptual surface 是為了保存 product behavior contract；設計落地時第一層 IA 以 v2 visual nav 為準

---

## 0. 全站共用

### 0.1 Header（`src/components/Header.jsx:10-360`）

**Purpose**：全站殼層 · tabs / portfolio switcher / view-mode badge / bell / ghost actions

**Content fields**：

- `cloudSync` / `saved` / `refreshPrices` / `priceSyncStatus`
- `activePortfolioId` · `portfolioSummaries[]` · `viewMode`
- `urgentCount` · `todayAlertSummary`
- `TABS[]` · 當前 `tab`
- `workflowCue`（onboarding hint）

**States**：

- `overview`：activeRouteLabel 顯示 overview
- `portfolio`：active tab highlighted
- `insider-compressed`：persistent 「公司代表」badge
- `mobile`：primary tabs 顯示 + overflow drawer 收 secondary
- `switching`：switcher 開啟時其他 portfolio disabled / current 標記

**Interactions**：tab 點擊 → `setTab` / `openOverview` · 收盤價 refresh · weekly export copy/download · 備份/匯入 · onboarding · portfolio manager 開啟

### 0.2 OperatingContextCard（`src/components/common/OperatingContextCard.jsx:85-220`）

**Purpose**：跨 Daily / Dashboard / Research / News 的「下一步 / 今日狀態」hero

**Content fields**：`portfolioLabel` · `holdingsCount` · `pendingCount` · `attentionCount` · `activeEventCount` · `refreshBacklogCount` · `headline` · `latestInsightSummary` · `nextActionLabel` · `nextActionReason` · `focus`

**States**：

- `no_context` / `no_summary`：null（不渲染）
- `home_variant`：headline + chips
- `default`：compact context chips

**Interactions**：本身無 · parent 決定 navigation CTA。

### 0.3 StaleBadge（`src/components/common/StaleBadge.jsx:39-152`）

**Purpose**：資料 freshness flag · 在 overview / dashboard / holdings / daily / events / research 多 route 顯示

**Content fields**：`status` · `resource` · `updatedAt` · `dossier` · `field` · `label`

**States**：

- `fresh`：「最新」(or hidden 除非 `showFresh=true`)
- `stale`：「偏舊」
- `missing`：「待補」
- `failed`：「失敗」

**Interactions**：hover title only · 無 click 動作。

### 0.4 AccuracyGateBlock（`src/components/common/AccuracyGateBlock.jsx:14-179` + `src/lib/accuracyGateUi.js`）

**Purpose**：AI insight gate · 當 auth / stale / fundamentals / insider / prompt / quota / timeout 風險存在時，**不顯示**不可靠結論

**Content fields**：`reason` · `resource` · `headline` · `body` · `context` · `retryDisabled` · `requiresLogin`

**States**：

- `inline`：card with dismiss / retry / login
- `auth_required`：login CTA primary
- `retryable`：retry CTA primary
- `dismissed`：parent 隱藏（key 變才再顯）

**Interactions**：dismiss · retry · login

### 0.5 EmptyState（`src/components/common/EmptyState.jsx:5-289`）

**Purpose**：共用 resource empty surface

| Resource   | Title                | CTA          |
| ---------- | -------------------- | ------------ |
| `holdings` | 還沒加股             | 上傳成交單   |
| `thesis`   | 這檔尚無論述         | 記下買進理由 |
| `events`   | 未來 30 天無重大事件 | （無）       |
| `research` | 此股暫無深度研究     | （無）       |
| `overview` | 還沒有任何組合資料   | 上傳成交單   |

### 0.6 DataError（`src/components/common/DataError.jsx:42-128`）

**Purpose**：in-place soft error · 避免整頁崩潰 · 401 / 404 / 5xx / offline

| Status  | Copy                                           | 行為                                                     |
| ------- | ---------------------------------------------- | -------------------------------------------------------- |
| 401     | 需要登入後才能用 / tracked-stocks session 過期 | 提供 manual retry / 不再 auto-nav 到假 login（per HB-5） |
| 404     | resource-specific empty unavailable            | 提供 retry                                               |
| 5xx     | 服務暫時不穩 · 正在重試                        | auto retry                                               |
| offline | 網路不穩 · 自動重連中                          | auto retry                                               |

**Interactions**：manual retry · dismiss · auto retry for offline / 5xx

### 0.7 ReviewGateCard（`src/components/reports/DailyReportPanel.jsx:343-381`）

**Purpose**：Daily 前置復盤 gate · 有未復盤事件時先提示去 News/Review

**Content fields**：`pendingReviewItems[]` · `count` · `first item title` · `actionLabel`

**States**：`pending`（card 顯示）/ `none`（隱藏）

**Interactions**：navigate review → setTab(news) + expand first event

### 0.8 View modes（`src/lib/viewModeContract.js:3-7` enum · `:86-112` rules · `:94-102` 規則 dispatch）

| Mode (code value)    | 對應 portfolio 類型           | 行為差異                                                                                                                    |
| -------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `retail`             | 散戶 / 一般                   | 顯示完整 per-stock pnl / thesis / 行動建議                                                                                  |
| `insider-compressed` | 公司代表（如示範乙董座 9990） | 加 compliance badge + 隱藏 per-stock pnl row + buy/sell wording 改 compliance-safe copy + AI insight 改 aggregate narrative |

> **命名注意**：source 真值是 `insider-compressed`（hyphen），文件 prose 也統一用 hyphen。早期 prose 偶有底線寫法 `insider_compressed`，**請設計以 hyphen 版為準**。

每個 surface 個別 view-mode 行為見 §14。

---

## 1. /overview · 跨組合總覽

**File evidence**：`src/components/AppPanels.jsx` · `src/hooks/usePortfolioPanelsContextComposer.js` · `src/components/overview/OverviewPanel.jsx`

### 1.1 Purpose

跨組合總覽 · 比較所有 portfolio 的總值 / 損益 / 重複持股 / 待處理事項。

### 1.2 Data sources

- Hook return：`portfolios` · `marketPriceCache` · `overviewPortfolios` · `overviewTotalValue` · `overviewTotalPnl` · `overviewDuplicateHoldings` · `overviewPendingItems` · `activePortfolioId` · `dashboardHeadline`
- localStorage：`pf-portfolios-v1` · `pf-active-portfolio-v1` · `pf-market-price-cache-v1`
- Runtime builders：`buildOverviewRuntimeData` · `buildOverviewDashboardHeadline`（#1099 PR-b 起只看待處理事件與重複部位，不再讀 compare strip；見 [2026-10-01 decision](../decisions/2026-10-01-overview-cross-portfolio-today-verdict-withheld.md)、OVERVIEW LOCK 契約 5）

### 1.3 Cards in order

1. **overview-header** · 跨組合 headline
   - Fields：`portfolioCount` · `totalValue` · `totalPnl` · `dashboardHeadline` · `activePortfolioId` · `freshness`
   - Interactions：click 「返回目前組合」exit → 進當前 portfolio dashboard

2. **kpi-cards** · 總值與損益 KPI
   - Fields：`portfolioCount` · `totalValue` · `totalPnl`

3. **portfolio-summary-list** · 各組合卡片
   - Fields：`portfolio.id` · `name` · `totalValue` · `pnl` · `holdingCount` · `duplicateFlags`
   - Interactions：click portfolio → `onSwitch(portfolio.id)`

4. **duplicate-holdings** · 重複持股
   - Fields：`code` · `name` · `portfolios[]` · `aggregateValue`

5. **pending-items** · 待處理項目
   - Fields：`portfolioId` · `label` · `reason` · `count`
   - Interactions：click item → `onSwitch(item.portfolioId)`

### 1.4 States

- `empty`：`EmptyState resource=overview`（per R32 R5 規定 · 即使空 audit 內容仍顯示 DuplicateHoldings + PendingItems if any）
- `loading`：`OverviewPanelSkeleton`
- `error`：route ErrorBoundary
- `data`：headline 有待處理事件或重複部位時顯示該句，兩者皆無則不渲染（#1099 PR-b 起，OVERVIEW LOCK 契約 5）；5 張 cards 照舊

### 1.5 Modal / Drawer：無

### 1.6 View-mode diff

- `retail`：aggregate 全顯
- `insider-compressed`：overview 本身 aggregate · insider 規則切到單 portfolio 後才生效

---

## 2. /portfolio/:id · Dashboard（持倉首頁）

**File evidence**：`src/components/AppPanels.jsx` · `src/hooks/usePortfolioPanelsContextComposer.js` · `src/components/overview/DashboardPanel.jsx`

### 2.1 Purpose

Portfolio 首頁 · 快速回答「今天下一步做什麼 / 哪些持股 / 事件 / 研究需要注意」。

### 2.2 Data sources

- Hook return：`holdings` · `watchlist` · `holdingDossiers` · `targets` · `fundamentals` · `todayTotalPnl` · `newsEvents` · `dailyReport` · `urgentCount` · `todayAlertSummary` · `portfolioId` · `portfolioName`
- Derived：`totalVal` · `totalCost` · `winners[]` · `losers[]` · `latestInsight` · `dataRefreshRows` · `viewMode`（`compareStrip` 已於 2026-10-01 決議退役：dashboard 本來就沒有渲染它，#1099 PR-b 刪除傳遞；見 [decision](../decisions/2026-10-01-overview-cross-portfolio-today-verdict-withheld.md)）
- localStorage：`pf-<id>-holdings-v2` · `pf-<id>-watchlist-v1` · `pf-<id>-holding-dossiers-v1` · `pf-<id>-targets-v1` · `pf-<id>-fundamentals-v1` · `pf-<id>-daily-report-v1` · `pf-<id>-news-events-v1`

### 2.3 Cards in order

> 本清單原本把 `dashboard-compare-strip`（組合比較條，`buildDashboardCompareStrip`）列為第 1 張卡，那是誤列：dashboard 從沒渲染它，`DashboardPanel` 只解構 `_compareStrip`、不使用。2026-10-01 決議整條退役，#1099 PR-b 刪 builder，見 [decision](../decisions/2026-10-01-overview-cross-portfolio-today-verdict-withheld.md)。已從清單移除，以下重新編號。

1. **operating-context** · 下一步 hero · §0.2
2. **stale-badge** · freshness flag · §0.3
3. **portfolio-health** · 持倉摘要（`totalVal` · `totalCost` · `todayTotalPnl` · `winners` · `losers` · `urgentCount`）
4. **ai-insight** · headline（`latestInsight` · `dailyReport.aiInsight` · `accuracyGate`）· States：`gated`（AccuracyGateBlock）/ `empty`（無 insight 文）/ `data`（insight card）
5. **refresh-rows** · 資料補齊狀態（`code` · `targetStatus` · `fundamentalsStatus` · `updatedAt`）

### 2.4 Modal / Drawer：無

### 2.5 View-mode diff

- `retail`：完整 per-stock winners/losers + AI insight
- `insider-compressed`：顯示 compliance note · per-stock action 隱藏或 aggregate（per VIEW_MODE_RULES）

---

## 3. /portfolio/:id/holdings · 持股工作台

**File evidence**：`src/components/AppPanels.jsx` · `src/hooks/usePortfolioPanelsContextComposer.js` · `src/components/holdings/HoldingsPanel.jsx` · `HoldingsTable.jsx` · `HoldingDetailPane.jsx` · `HoldingDrillPane.jsx` · `HoldingsRightRail.jsx` · ~~`SupplyChainView.jsx`~~（2026-09-09 #1117 已刪：零 importer，不再是 current file evidence）

### 3.1 Purpose

持股工作台 · row/table + inline drill + detail drawer 檢查每檔持股的部位 / 論述 / 估值 / 資料新鮮度。（供應鏈 view：`SupplyChainView.jsx` 於 2026-09-09 #1117 刪除，零 importer；本節不再宣稱有供應鏈 UI，`src/components/holdings` 無替代元件。）

### 3.2 Data sources

- Hook return：`portfolioId` · `portfolioName` · `holdings` · `holdingDossiers` · `newsEvents` · `dailyReport` · `analysisHistory` · `researchHistory` · `strategyBrain` · `todayTotalPnl` · `reversalConditions`
- Derived：`totalVal` · `totalCost` · `winners[]` · `losers[]` · `holdingsIntegrityIssues` · `dossierByCode` · `detailDossier` · `viewMode`
- localStorage：`pf-<id>-holdings-v2` · `pf-<id>-holding-dossiers-v1` · `pf-<id>-daily-report-v1` · `pf-<id>-analysis-history-v1` · `pf-<id>-research-history-v1` · `pf-<id>-news-events-v1` · `pf-<id>-brain-v1` · `pf-<id>-reversal-v1`

### 3.3 Cards in order

1. **holdings-summary** · 持倉總覽（`totalVal` · `totalCost` · `todayTotalPnl` · `holdingCount`）
2. **filter-chip-bar** · 多層篩選列 · interactions：click chip → filter table · clear → reset
3. **integrity-warning** · 資料完整性提醒（`missing-price holdings`）
4. **portfolio-health-check** · 產業 / 集中度檢查
5. **top5-holdings** · Top 5 持股（`code` · `name` · `marketValue` · `weight`）
6. **win-loss-summary** · 贏家 / 輸家
7. **holdings-table** · 持股表
   - Fields：`code` · `name` · `qty` · `cost` · `price` · `value` · `pnl` · `pct` · `target` · `thesis` · `stale badges` · `peer ranking` · `sparkline`
   - States：`empty`（EmptyState resource=holdings）/ `loading` skeleton / `error` DataError in drill / `data` sortable rows
   - Interactions：sort → re-order · expand row → HoldingDrillPane · detail button → `?stock=<code>` · thesis quick form when enabled
8. **right-rail** · 今日 do/dont/risk（`principles` · `todayDo` · `todayDont` · `riskAlerts`）

### 3.4 Modal / Drawer

| ID                    | Trigger                                     | Content fields                                                                                                                                                                                    | Behavior                                                                                       |
| --------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `holding-detail-pane` | Click row detail button → `?stock=<code>`   | `code` / `displayName` / `position` / `thesis` / `pillarStatus` / `valuation` / `freshness` / `recentDailyMentions` / `latestResearchSlice` / `relatedEvents` / `institutionalFlow` / `sparkline` | desktop right drawer · mobile bottom sheet · focus trap · close via X / overlay click / Escape |
| `holding-drill-pane`  | Inline expand row（不開 drawer · URL 不變） | `thesis card` / `valuation card` / `target card` / `freshness card` / `compliance note`                                                                                                           | row 內 expand · retail 完整 / insider-compressed 走 CompressedHoldingPane                      |

### 3.5 View-mode diff

- `retail`：完整 row pnl + thesis diff + valuation detail
- `insider-compressed`：CompressedHoldingPane · 隱藏 pillar diff / valuation detail · 加 compliance message

### 3.6 State machine

URL query 控 drawer：

- 無 stock query → drawer 關
- `?stock=<code>` + dossier exists → drawer 開
- 關閉 → 移除 stock query（URL 同步）

---

## 4. /portfolio/:id/watchlist · 觀察股

**File evidence**：`src/components/AppPanels.jsx` · `src/hooks/usePortfolioPanelsContextComposer.js` · `src/components/watchlist/WatchlistPanel.jsx`

### 4.1 Purpose

管理觀察股 · 依事件 / 目標距離 / 追蹤狀態決定是否轉入持股或移除。

### 4.2 Data sources

- Hook return：`watchlist` · `newsEvents` · `expandedStock` · `setExpandedStock`
- Derived：`watchlistRows[]` · `watchlistFocus`
- localStorage：`pf-<id>-watchlist-v1` · `pf-<id>-news-events-v1`

### 4.3 Cards in order

1. **watchlist-focus** · 觀察焦點（依 `trackingCount + pendingCount` 排序）
   - Fields：`item.name` · `code` · `status` · `summary` · `action` · `price` · `target` · `upside` · `relatedEvents`
2. **empty-watchlist** · 空觀察名單（CTA 「新增第一檔」）
3. **controls** · 搜尋 / 排序 / 新增（`searchQuery` · `sortBy`）· interactions：type → filter rows · sort change → reorder · add → 開 WatchlistEditor
4. **watchlist-rows** · 觀察股列表
   - Fields：`code` · `name` · `price` · `target` · `upside` · `tone` · `thesis` · `events`
   - Interactions：click row → expand · edit → WatchlistEditor · delete → handler

### 4.4 Modal / Drawer

| ID                 | Trigger        | Content fields                                                               | Actions               |
| ------------------ | -------------- | ---------------------------------------------------------------------------- | --------------------- |
| `watchlist-editor` | Add / edit row | `code` · `name` · `price` · `target` · `status` · `tone` · `thesis` · `note` | save / delete / close |

### 4.5 View-mode diff

- `retail`：per-ticker observation rows + event details
- `insider-compressed`：暫無專屬 hook · 若引入應 summarize by clusters · 避免 buy/sell wording

### 4.6 State machine

local editor open / editing / closed only

---

## 5. /portfolio/:id/daily · 收盤分析

**File evidence**：`src/components/AppPanels.jsx` · `src/hooks/usePortfolioPanelsContextComposer.js` · `src/lib/dailyReportComposer.js` · `src/components/reports/DailyReportPanel.jsx` · `DailyHero/Pillars/HoldingActions/ArchiveTimeline/HitRateChart`

### 5.1 Purpose

收盤後儀式化檢查 daily report · 分 `waiting / partial / ready` 三 state 呈現今日摘要 / 待補資料 / 復盤 gate / 歷史命中率 / 壓力測試。

### 5.2 Data sources

- Hook return：`portfolioId` · `dailyReport` · `analysisHistory` · `newsEvents` · `strategyBrain` · `staleStatus` · `operatingContext` · `maybeAutoConfirmDailyReport` · `analyzing` · `analyzeStep`
- Local state：`dailyExpanded` · `stressResult` · `stressTesting` · `expandedNews`
- localStorage：`pf-<id>-daily-report-v1` · `pf-<id>-analysis-history-v1` · `pf-<id>-news-events-v1` · `kb-feedback-log`
- API：`/api/analyze` (workflow + stress mutation)

### 5.3 Cards in order

1. **compliance-note**（insider-compressed top banner / retail 隱藏）
2. **operating-context** · 下一步 hero · §0.2
3. **freshness** · 資料狀態（`staleStatus` + freshness label）
4. **morning-note**（`todayEvents` · `holdingStatus` · `watchlistAlerts` · `announcements`）
5. **daily-hero** · 今日摘要
   - Fields：`hero.date` · `hero.title` · `copyText` · `streaming`
   - States：
     - `waiting`：「等明早 08:30 收盤後再開」
     - `partial`：「資料已收齊 · 點下方按鈕開始分析」 + DailyPartialPendingCta（per R31 PRIO 0 fix）
     - `ready`：insight summary 顯示
   - Interactions：copy summary
6. **daily-pillars** · 三支柱摘要（`eventText` · `riskText` · `fundamentalText`）· 只在 `ready` 顯示
7. **holding-actions** · 個股行動（`code` · `name` · `action` · `reason`）· retail+ready 顯示 / insider 隱藏
8. **waiting-or-partial-cta** · 等待/部分資料 CTA · interactions：start analysis / navigate review
9. **archive-hit-rate** · 歷史紀錄與命中率（`archive dates` · `selectedDate` · `hitRows`）
10. **report-body** · Daily report detail
    - Fields：`analysisStage` · `ritualMode` · `sameDayDiff` · `summary` · `holdingsChanges` · `anomalies` · `eventCorrelations` · `eventAssessments` · `brainAudit` · `needsReview` · `aiInsight`
    - Interactions：expand summary · rerun · go research · feedback helpful/misleading

### 5.4 Modal / Drawer

| ID                     | Trigger                                                   | Content                                                            | States                                                                |
| ---------------------- | --------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------- |
| `stress-result-dialog` | DailyAnalysisEmpty stress test CTA → `runStressTest` 完成 | `scenario result payload` · `summary` · `risk flags`               | closed (null) / loading (`stressTesting=true`) / open (result exists) |
| `accuracy-gate-inline` | `resolveDailyAccuracyGate` returns gate                   | `resourceLabel` · `reasonLabel` · `headline` · `body` · 三 actions | inline · §0.4                                                         |
| `review-gate-card`     | Pending review items exist                                | §0.7                                                               | pending / none                                                        |

### 5.5 View-mode diff

- `retail`：完整 per-stock changes / anomalies / correlations / actions
- `insider-compressed`：top compliance note + aggregate summary only · 隱藏 DailyHoldingActions + per-stock diff

### 5.6 State machine（mermaid）

```mermaid
stateDiagram-v2
  [*] --> waiting
  waiting --> partial: selectedReport exists AND has changes AND no insight
  waiting --> ready: selectedReport has insight
  partial --> ready: AI insight arrives
  ready --> waiting: selected archive/report missing or waiting flag true
  note right of waiting
    dailyReportComposer.js:60-65
    waitingForFreshData OR (!hasInsight && !hasChanges)
  end note
```

---

## 6. 籌碼 surface（internal tab key: `research`）

**File evidence**：`src/components/AppPanels.jsx` · `src/hooks/usePortfolioPanelsContextComposer.js` · `src/components/chips/ChipsPanel.jsx` · `src/hooks/api/useChipsOverview.js`

### 6.1 Purpose

把市場資金流、大戶／法人趨勢與持倉籌碼放在同一條敘事；只在來源、日期與數值可驗證時給方向性結論。

### 6.2 Data sources

- Panel input：`portfolioId` · `holdings` · `resolvedTradingDay` · `asOfIsFallback`
- API：`/api/chips-overview`
- Provenance：response status · resolved trading day · sector-flow tier · per-section freshness

### 6.3 Sections in fixed order

1. **錢往哪裡跑** · 產業資金光譜 + held-sector hero
2. **誰在悄悄買** · radar cards；未完成或不可驗證時明示 unavailable
3. **你的股票，誰在買賣** · focus cards + holdings table

### 6.4 States

- `live`：可驗證同一期資料，才顯示方向性 hero
- `lkg`：可驗證歷史資料，標示非即時且不延伸成「本週」結論
- `unavailable/degraded`：保留來源與錯誤提示，不用示意數字補洞
- `demo`：示意資料有獨立標籤，不得混成 production truth

### 6.5 Modal / Drawer

無。

### 6.6 View-mode diff

目前兩種 view mode 共用同一籌碼 surface；資料誠實與 provenance gate 不因 mode 放寬。

---

## 7. /portfolio/:id/events · 事件追蹤

**File evidence**：`src/components/AppPanels.jsx` · `src/hooks/usePortfolioPanelsContextComposer.js` · `EventsPanel.jsx` · `EventsTimeline.jsx` · `EventCountdownBadge.jsx`

### 7.1 Purpose

事件追蹤頁 · 把近期催化 / 股利 / 財報 / 法說 / 新聞事件依時間與類型整理 · 支援復盤。

### 7.2 Data sources

- Hook return：`newsEvents` · `relayPlanExpanded` · `filterType` · `filteredEvents`
- Fallback：`NEWS_EVENTS` only when portfolio newsEvents is `null/undefined`（per HE-1：`[]` 視為 true-empty 不 fallback）
- localStorage：`pf-<id>-news-events-v1`

### 7.3 Cards in order

1. **freshness** · events freshness badge
2. **relay-plan** · 接力追蹤計畫 · interactions：toggle expand
3. **event-type-filter** · 事件類型 filter · interactions：click type → `setFilterType`
4. **catalyst-filter** · 催化分類 filter
5. **timeline** · 事件時間軸（`event date` · `label` · `daysFromToday` · `grouped markers`）· States：`empty`（EmptyTimelineState）/ `data`
6. **event-cards**（`title` · `date` · `type` · `stocks[]` · `prediction` · `review` · `context` · `countdown`）· interactions：toggle card · review action · show informational

### 7.4 Modal / Drawer：無

### 7.5 View-mode diff

- `retail`：完整 prediction meta + review detail per ticker
- `insider-compressed`：insider self-stock predictionMeta returns null · informational/self-stock content collapsed or compliance-safe

### 7.6 State machine

`filterType` / `catalystFilter` → `filteredEvents` → timeline / cards

---

## 8. /portfolio/:id/news · 情報脈絡

**File evidence**：`src/components/AppPanels.jsx` · `src/hooks/usePortfolioPanelsContextComposer.js` · `NewsPanel.jsx`

### 8.1 Purpose

情報脈絡頁 · 抓取 / 整理持股相關新聞 · 提供閱讀狀態 / filter / 影響摘要 / 跳轉 daily 復盤。

### 8.2 Data sources

- Hook return：`portfolioId` · `newsEvents` · `holdings` · `holdingCodes` · `operatingContext` · `reviewingEvent` · `reviewForm` · `expandedNews` · `viewMode`
- NewsFeedSection：`requestHoldingCodes` · cached request payload · preview news items
- localStorage：`pf-<id>-news-events-v1` · `pf-<id>-holdings-v2`
- API：`/api/news-feed`

### 8.3 Cards in order

1. **operating-context** · 下一步 hero
2. **view-mode-notice** · 合規提示（insider-compressed only）
3. **news-feed-section**
   - Fields：`items[]` · `source` · `publishedAt` · `relatedStocks` · `impact` · `read state`
   - States：`loading` · `error`（DataError news/offline/5xx）· `data` cards · `empty` no related news
   - Interactions：toggle read · expand mobile page · reset filters · navigate daily
4. **filters** · ticker / source / impact filters · interactions：click chip → filter · reset
5. **review-inline** · 事件復盤 form（`actual` · `actualNote` · `lessons` · `exitDate` · `priceAtExit`）· interactions：submitReview · cancelReview

### 8.4 Modal / Drawer：無

### 8.5 View-mode diff

- `retail`：ticker side notes + per-news related stock context
- `insider-compressed`：normalize insider news items · 隱藏 ticker side notes · aggregate clusters

### 8.6 State machine

feed request → loading / error / data; review state null / event → inline form

---

## 9. /portfolio/:id/trade · 上傳成交

**File evidence**：`src/components/AppPanels.jsx` · `src/hooks/usePortfolioPanelsContextComposer.js` · `useTradeCaptureRuntime.js` · `TradePanel.jsx` · `TradeWizard.jsx` · `TradeDisclaimerModal.jsx` · `tradeCompliance.js` · `tradeApply.js`

### 9.1 Purpose

上傳或手動輸入成交 · 解析 / 補 memo / 預覽 holdings/log 變更 · 通過 disclaimer 後套用。

### 9.2 Data sources

- Hook return：`portfolioId` · `holdings` · `tradeLog` · setters + helpers
- Runtime：`uploads` · `activeUpload` · `parsed` · `previewEntries` · `memo state` · `tradeDisclaimer` · `submittingTrade`
- localStorage：`trade-disclaimer-v1-ack-at` · `pf-<id>-holdings-v2` · `pf-<id>-log-v2` · `pf-<id>-targets-v1` · `pf-<id>-fundamentals-v1`
- API：`/api/parse` · `/api/trade-audit`

### 9.3 Cards in order

1. **trade-disclaimer-modal** · 交易前提醒 · States：`first_or_expired_ack`（modal 開）/ `acked`（關閉）
2. **trade-wizard** · 4 step wizard
3. **legacy-upload-dropzone** · 截圖上傳 / 多張 queue
4. **parse-results** · 解析結果 + memo
5. **manual-entry** · 手動成交 / 目標價 / 基本面補登

### 9.4 Modal / Drawer

#### `trade-disclaimer-modal`

- Trigger：first trade entry · 或 confirm 時 ack 缺失 / 過期
- Fields：`mode subtitle` · `warning copy` · `checklist checkbox` · `ackedAt`
- States：`open_unchecked`（confirm disabled）/ `open_checked`（confirm enabled）/ `closed_acked`（store `trade-disclaimer-v1-ack-at`）
- Actions：check ack · confirm · focus trap

#### `trade-wizard` · 4 步驟

| Step        | Content fields                                                              | Actions                                    |
| ----------- | --------------------------------------------------------------------------- | ------------------------------------------ |
| **Upload**  | file / pasted text / manual trade（code/name/action/qty/price）             | parse file · parse text · add manual trade |
| **Parse**   | `tradeDate` · `trades[]` · `confidence` · `unconfirmed actions` · `note`    | back · continue to preview                 |
| **Preview** | `changes[]` · `before/after holdings` · `blockReason` · `disclaimerAckedAt` | back · confirm apply                       |
| **Apply**   | `result` · `applied count`                                                  | reset                                      |

States：`parsing` disabled buttons · `parse_error` error banner · `applying` confirm disabled/loading · `done` result card

### 9.5 View-mode diff

- `retail`：完整 trade capture/apply flow
- `insider-compressed`：route 仍可存在 · 但 design 應避免 advisory language · disclaimer 必保留

### 9.6 State machine（mermaid）

```mermaid
stateDiagram-v2
  [*] --> disclaimer
  disclaimer --> upload: ack valid
  upload --> parse: parse file/text/manual success
  parse --> upload: back
  parse --> preview: trades exist and actions confirmed
  preview --> parse: back
  preview --> disclaimer: ack expired at confirm
  preview --> apply: confirm apply
  apply --> done: persistTradeApply success
  apply --> preview: apply error
  done --> upload: reset
```

---

## 10. /portfolio/:id/log · 交易日誌

**File evidence**：`src/components/AppPanels.jsx` · `src/hooks/usePortfolioPanelsContextComposer.js` · `LogPanel.jsx`

### 10.1 Purpose

交易日誌 · 合併本機 `tradeLog` 與 audit entries · 提供搜尋 / filter / 單筆交易詳情。

### 10.2 Data sources

- Hook return：`portfolioId` · `tradeLog`
- LogPanel：`auditEntries` from `buildTradeAuditUrl(portfolioId)`
- localStorage：`pf-<id>-log-v2`
- API：`/api/trade-audit?portfolioId=<id>&limit=...`

### 10.3 Cards in order

1. **summary-stats**（`journal count` · `localOnlyCount` · `audit count` · `freshness`）
2. **filters** · 搜尋 / action / month / stock filters · interactions：type/select → `filterJournalItems`
3. **journal-list** · 交易列表
   - Fields：`date` · `action` · `code` · `name` · `qty` · `price` · `reason preview` · `source`
   - States：`loading`（LogPanelSkeleton）/ `empty`（EmptyLogState）/ `filter_empty`（SoftMessage）/ `data`
   - Interactions：click item → select detail
4. **journal-detail** · 單筆詳情（`trade fields` · `memo questions` · `audit before/after counts` · `holdings delta` · `timestamps`）

### 10.4 Modal / Drawer：無

### 10.5 View-mode diff

- `retail`：完整 per-trade detail
- `insider-compressed`：應 aggregate / suppress per-stock pnl/advice if route exposed

### 10.6 State machine

audit loading / error / data + `selectedItemId`

---

## 11. 共用 Modal / Drawer / Wizard 索引

| ID                       | 出現 route                   | §節  |
| ------------------------ | ---------------------------- | ---- |
| `holding-detail-pane`    | holdings                     | §3.4 |
| `holding-drill-pane`     | holdings                     | §3.4 |
| `watchlist-editor`       | watchlist                    | §4.4 |
| `trade-disclaimer-modal` | trade                        | §9.4 |
| `trade-wizard` (4 step)  | trade                        | §9.4 |
| `stress-result-dialog`   | daily                        | §5.4 |
| `accuracy-gate-inline`   | daily / dashboard / holdings | §0.4 |
| `review-gate-card`       | daily                        | §5.4 |

---

## 12. State Machines 全集（mermaid）

### 12.1 Daily report state（per `dailyReportComposer.js:60-65`）

```mermaid
stateDiagram-v2
  [*] --> waiting
  waiting --> partial: selectedReport exists AND has changes AND no insight
  waiting --> ready: selectedReport has insight
  partial --> ready: AI insight arrives
  ready --> waiting: selected archive/report missing or waiting flag true
```

### 12.2 Trade Wizard state

> **拓撲**：`trade-disclaimer-modal` 是**外部 runtime gate**（`TradePanel.jsx:1377-1394` + `useTradeCaptureRuntime.js:62-69, 570-585`），**不是**內部 wizard step；wizard 自身只有 4 step（Upload / Parse / Preview / Apply）。`disclaimer` 在 confirm 前由 runtime 檢 `trade-disclaimer-v1-ack-at`，過期或缺失就攔在 modal、ack 後才放 wizard 進 apply。

```mermaid
stateDiagram-v2
  state "External: disclaimer modal (runtime gate)" as DISC
  state "Wizard internal" as WIZ {
    [*] --> upload
    upload --> parse: parse file/text/manual success
    parse --> upload: back
    parse --> preview: trades exist and actions confirmed
    preview --> parse: back
    preview --> apply: confirm AND ack valid
    apply --> done: persistTradeApply success
    apply --> preview: apply error
    done --> upload: reset
  }
  [*] --> DISC: first entry / ack missing
  DISC --> upload: ack valid (acked at)
  preview --> DISC: confirm but ack expired
  DISC --> preview: re-ack returns to current step
```

### 12.3 Chips provenance state

```mermaid
stateDiagram-v2
  [*] --> loading
  loading --> live: verified current source + date + values
  loading --> lkg: verified historical source
  loading --> unavailable: missing / degraded / unverifiable
  live --> lkg: current source ages out
  live --> unavailable: provenance gate fails
  lkg --> live: verified current snapshot arrives
  unavailable --> live: verified current snapshot arrives
  unavailable --> lkg: verified historical snapshot arrives
```

### 12.4 Auth gate state（per `src/lib/authSession.js:47-64`）

> **拓撲**：`anonymous / valid / expired` 是 `authSession.js` 本身的 cookie state · `401` 不是 authSession 的 enum，而是**外部 API/resource 的 gate classification**，由 caller（DataError / AccuracyGate / API hook）疊加在 authSession 上面。

```mermaid
stateDiagram-v2
  state "authSession.js cookie state" as COOKIE {
    [*] --> anonymous
    anonymous --> valid: cookie exists AND (exp future OR opaque)
    valid --> expired: cookie exp * 1000 <= nowMs
    expired --> anonymous: cookie removed
    valid --> anonymous: cookie removed
    anonymous --> valid: re-login (cookie set)
    expired --> valid: re-login (cookie refreshed)
  }
  state "External resource gate (DataError / AccuracyGate / API hook)" as EXT {
    [*] --> ok
    ok --> resource_401: API returns 401 OR gate classifies auth-required
    resource_401 --> ok: re-login + retry
  }
  COOKIE --> EXT: any gated API call
```

---

## 13. Empty States 全集

| Route                | Empty 元件                                                                                     | Title / Copy                             | CTA                          |
| -------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------- |
| `/overview`          | `EmptyState resource=overview`                                                                 | 還沒有任何組合資料                       | 上傳成交單                   |
| `/portfolio/:id`     | 無專屬 EmptyState · 用 zero holdings/watchlist + AccuracyGate/StaleBadge                       | —                                        | —                            |
| `/holdings`          | `EmptyState resource=holdings`                                                                 | 還沒加股                                 | 上傳成交單                   |
| `/holdings` filtered | `HoldingsFilteredEmptyState`                                                                   | filter 把列篩光                          | reset filter                 |
| `/watchlist`         | Panel 內 add CTA                                                                               | 開始追蹤觀察股                           | 新增第一檔 → WatchlistEditor |
| `/daily`             | `DailyAnalysisEmpty`（waiting + 無 dailyReport）+ `ReviewGateCard`（pending review）           | 等明早 / 點按鈕開始                      | 開始分析 / 先補復盤          |
| 籌碼 tab             | Panel 內 provenance-aware unavailable / degraded state                                         | 暫無可驗證籌碼資料                       | （無）                       |
| `/events`            | `EventsTimeline` 內 `EmptyTimelineState` · 同 `EmptyState resource=events`                     | 未來 30 天無重大事件                     | （無）                       |
| `/news`              | feed section 內 loading/error/empty · DataError news 404 copy「這段新聞暫時沒撈到 · 晚點再看」 | —                                        | retry                        |
| `/trade`             | 無 blank-page empty · upload/manual entry 是 default empty affordance                          | —                                        | —                            |
| `/log`               | `EmptyLogState`（無 journal/audit）· `SoftMessage`（filter 把列篩光）                          | 還沒交易紀錄                             | —                            |
| Detail empty         | `EmptyState resource=thesis` / `SoftEmpty`                                                     | 這檔尚無論述 / 無 recent research/events | 記下買進理由                 |

---

## 14. View-Mode Diff 矩陣

| Route                        | retail                                                                          | insider-compressed                                                           |
| ---------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `/overview`                  | aggregate IA                                                                    | 同 retail（insider 規則切到單 portfolio 後才生效）                           |
| `/portfolio/:id` (dashboard) | 完整 per-stock winners/losers/insight                                           | compliance badge/note + aggregate-safe headline                              |
| `/holdings`                  | row pnl + thesis diff + valuation detail                                        | CompressedHoldingPane · 隱藏 pillar/valuation/per-stock diff                 |
| `/watchlist`                 | per-ticker observation rows                                                     | 暫無專屬 mode · 若引入應 cluster summary + 避 advisory wording               |
| `/daily`                     | DailyHoldingActions + HoldingsChanges + Anomalies + EventCorrelations per stock | top compliance note + aggregate summary only                                 |
| 籌碼 tab                     | verified market / holding chip data                                             | 同一 provenance gate，不降低資料標準                                         |
| `/events`                    | prediction/review per event                                                     | insider self-stock predictionMeta null + safe informational groups collapsed |
| `/news`                      | ticker side notes + per-news related stock context                              | normalize insider news items + aggregate clusters                            |
| `/trade`                     | full capture/apply flow                                                         | route 仍可存在 · 必保 disclaimer + 避 advisory framing                       |
| `/log`                       | per-trade journal detail                                                        | 應 aggregate + suppress per-stock advice                                     |

---

## 15. 給 Claude Design 的不變式（這些不要動）

1. **IA 結構**：本檔以 canonical `AppPanels` 的 conceptual surfaces 整理 · 對應 SA `docs/specs/2026-04-18-portfolio-dashboard-sa.md:140-158` 的 formal page contract；surface 可重新組合視覺，但不可讓功能或 state contract 消失
2. **Portfolio switcher 位置**：在 Header · 不可移到 sidebar 或 floating（mobile sticky policy 限制 · per `docs/decisions/2026-04-24-mobile-sticky-policy.md`）
3. **Daily 三 state copy contract**（per R31 PRIO 0 fix · `dailyReportComposer.js:147`）：
   - `waiting` → 「等明早 08:30 收盤後再開」
   - `partial` → 「資料已收齊 · 點下方按鈕開始分析」+ DailyPartialPendingCta（**不能**改回「AI 正在分析」謊言）
   - `ready` → insight summary
4. **View-mode 規則**：retail / insider-compressed 兩 mode 行為不可合併 · 每 card 必有 view-mode behavior（per `src/lib/viewModeContract.js`）
5. **AccuracyGate 不可繞過**：AI insight 沒過 gate 就不能顯示結論（per `accuracyGateUi.js`）
6. **EmptyState resource semantics**：`[]` empty 是 user 真實「沒資料」· 不可 fallback 到 seed（per HE-1 fix · `appShellRuntime.js:39-41`）
7. **Trade disclaimer 必出現**：first trade entry 或 ack 過期時必顯示 disclaimer modal（per `tradeCompliance.js`）
8. **Insider 9990 規則**：`9990` 在示範乙是自家股 · system 不出 buy/sell 建議（per SA §4.2）
9. **URL ↔ state sync**：`?stock=<code>` 控 detail pane · setTab 同步 path（per `useAppShellUiState.js`）
10. **HoldingDetailPane mobile 高度**：overlay 用 `100dvh`（不是 `100vh`）· 避免 iOS Safari URL bar 把 close button 切到 viewport 外（per R31+1 fix · `HoldingDetailPane.jsx:280-288` 為 100dvh root · `:296-310` 為 mobile panel `%` 高度）

**整體視覺系統由 Claude Design 自行設計** · 設計師可以參考 `docs/research/dashboard-redesign/INDEX.md` 25 ref + 29 pattern 拿 inspiration · 上述 10 條不變式之外的視覺判斷皆可重設。

---

## 16. 相關文件

- **SA / SD**：`docs/specs/2026-04-18-portfolio-dashboard-sa.md` + `-sd.md`（9 tab 結構 / state owner map / 元件 contract）
- **Spec 草案 (本次重設計)**：`docs/specs/2026-04-28-dashboard-redesign-spec.md`
- **Decision 草案**：`docs/decisions/2026-04-28-dashboard-redesign.md`
- **Research INDEX**：`docs/research/dashboard-redesign/INDEX.md`（25 ref + 29 pattern）
- **MISSION**：`docs/research/dashboard-redesign/MISSION.md`（5 design principles）
- **Pattern Matrix**：`docs/research/dashboard-redesign/pattern-matrix-v1.md`
- **R31 closure audit**（為何 PRIO 0 / HE-1 / HD-1 等 fix 不能反悔）：`docs/audits/2026-04-28-r29-r30-bug-consensus.md`

## 17. Sprint trail

完整 Round 1-2 mutual QA discussion：`.tmp/design-handoff/handoff-shared.md`（944 lines · Claude Round 1 scope + Codex Round 2 yaml deep-read with file:line evidence）
