# Decision · 收盤分析 state component isolation

**Date**: 2026-05-29
**Status**: ✅ 決議
**Owner**: Claude × Codex mutual QA (P0-β charter)
**Charter**: `.tmp/daily-improvement/claude-r2-charter.md` Phase 1 P0-β

## 決議

`DailyWaitingState` / `DailyPartialState` / `DailyReadyState` 三者**互不跨 state mount**。

具體規則：

- `data-daily-state="waiting"` surface 只能 render `DailyWaitingState`（含其 children）
- `data-daily-state="partial"` surface 只能 render `DailyPartialState`（含 partial-blocked variant 也走 `DailyPartialState` 或專屬 partial component · 絕不 mount `DailyReadyState`）
- `data-daily-state="ready"` surface 只能 render `DailyReadyState`
- legacy fallback (`data-daily-state="legacy"`) **不再** mirror ready meta stack 作 fallback · 改用 explicit error surface

## 背景

Codex R1 投資 (`.tmp/daily-improvement/codex-r1-pushback.md` §「跨 state 重複 mount」) 發現：

- `DailyReportPanel.jsx:1331-1364` 把 `DailyReadyState` mount 在 `data-daily-state="partial"` accuracy-blocked branch
- `StockBreakdownSection` mount 在 3 處 (partial evidence / DailyReadyState / legacy fallback)
- `AIInsightSection` mount 在 2 處 (READY meta / legacy fallback) · ready body 跟 ready meta 兩處同時 own 報告本體
- `DailyPillars` / `DailyHoldingActions` / `SameDayDiffCard` / `AnalysisStageCard` 等 metadata card 都 duplicate mount

用戶感「混亂成一團」的具體根因之一。

## 違規檢測

PR CI 必加 anti-regression：

```jsx
// tests/components/reports/state-isolation.test.jsx
it('partial surface never mounts DailyReadyState root', () => {
  const { queryByTestId } = render(<DailyReportPanel forceState="partial" accuracyBlocked />)
  expect(queryByTestId('daily-ready-state')).toBeNull()
})
```

## 違反此 decision = 推翻

未來 PR 若需打破隔離，必先寫新 decision 推翻此份 + 列具體 user-visible benefit (per CLAUDE.md「開新討論前必做」)。

## 影響範圍

- P0-β: 修 Mount #1 (Panel L1331-1364)
- Phase 2 P1-4 (extract DailyReportEvidenceSections): 同時順手把 StockBreakdownSection / AIInsight 等 cross-state mount 收斂
- Phase 3 P2-1 (DailyReadyMetaDisclosure): 拿掉 legacy fallback duplicate stack
