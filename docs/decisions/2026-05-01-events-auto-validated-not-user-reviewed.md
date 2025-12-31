# 事件驗證由系統自動完成，不要求使用者先復盤

**Date**: 2026-05-01  
**Status**: ✅ 決議  
**Owner**: Codex + Claude CLI mutual QA

事件的漲跌判斷由知識庫與收盤價 lifecycle 自動驗證，收盤分析只帶入「已驗證結論」與「仍在觀察清單」；使用者不能被 UI gate 要求先手動復盤。

## 決策

- Daily 收盤分析的主 CTA 不因 `needsReview` / pending event 而 disabled、改道或 early-return。
- `ReviewGateCard` 是 secondary information card，只提示事件正在自動驗證，不能阻擋分析。
- closed event verdict 的使用者文案統一用「驗證」：`驗證命中` / `驗證失準` / `已驗證` / `待驗證`。
- 情報 / 持倉 / 首頁 / operating context 只描述系統驗證與收盤分析比對，不再把事件處理描述成使用者 chores。

## Runtime 依據

- `src/hooks/useEventLifecycleSync.js` 在 app ready 後全域執行，不依賴使用者開哪個 tab。
- due `pending` event 先轉成 `tracking` 並記錄 `priceAtEvent`。
- `tracking` event 經過 3 天觀察窗後，`autoReviewEvent` 用最新收盤價比對 `pred` 與實際方向，寫入 `status: closed`、`actual`、`correct`、`autoReviewed`。
- `src/hooks/useDailyAnalysisWorkflow.js` 的 `runDailyAnalysis` 只把 `needsReview` 當報告資料，不把它當 blocker。
- `src/lib/accuracyGateUi.js` 的 Daily gate 只處理 auth、stale、quota、timeout、insider compliance 等可靠度問題，不以 pending event 阻擋分析。

## 本次同步更新的 surface

- `src/components/reports/DailyReportPanel.jsx`：Daily pending event card 改成自動驗證說明；主分析 CTA 保持可執行。
- `src/components/events/EventsPanel.jsx` + `EventCountdownBadge.jsx`：事件狀態與 verdict 改為驗證語意。
- `src/components/holdings/HoldingsTable.jsx`：跌幅提示改為「驗證」，文案指向收盤分析比對。
- `src/components/overview/DashboardPanel.jsx`：首頁 next-step 與 losing hero 改為收盤分析驗證。
- `src/components/common/OperatingContextCard.jsx` + `usePortfolioPanelsContextComposer.js`：待處理 badge 改為待驗證 / 自動驗證。
- `src/components/news/NewsPanel.jsx`、`AnxietyMetricsPanel.jsx`、`LogPanel.jsx`、`ResearchPanel.jsx`：移除使用者手動復盤 framing。
- `src/lib/promptTemplateCatalog.js`、`eventUtils.js`、`appMessages.js`、`dailyReportDiff.js`：AI prompt、證據 label、toast、diff label 改成事件驗證。

## 刻意不改名

- Internal schema / function names 仍保留 `review` / `needsReview` / `autoReviewEvent` / `eventReviewRuntime.js`。
- 原因：這些是歷史資料 contract 與程式內部 API 名稱；本決策只改使用者語意與 gate 行為，不做破壞性資料 migration。
- 測試檔名與歷史 audit / archived docs 不要求同步改名，但新 user-facing copy 不得新增「復盤」作為必要步驟。
