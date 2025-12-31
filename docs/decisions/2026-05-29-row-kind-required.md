# Decision · stock signal row 必須有 rowKind · READY 拒 fallback row

**Date**: 2026-05-29
**Status**: ✅ 決議
**Owner**: Claude × Codex
**Charter**: `.tmp/daily-improvement/claude-r2-charter.md` Phase 1 P0-γ
**Source spec**: `docs/specs/2026-05-13-daily-analysis-state-contract.md:199-224, 317-325`

## 決議

`stockBreakdownRows` / `stockSignals` 每 row 必有 `rowKind` field · enum:

- `ai`: AI 真實生成 (insight + signal 都齊)
- `fallback`: AI timeout/quota/error 後 fallback 生 (e.g. 用收盤價簡單規則)
- `error`: 嘗試生但 AI/parser error · 留紀錄不予判斷
- `legacy`: 既有 row 從 stale archive 來 · 沒 rowKind 標記

UI tier:

- `DailyReadyState` `StockBreakdownSection` 只 render `rowKind === 'ai'` row
- READY 顯示時若 `validCount === 0` (per spec `validCount > 0` requirement) → 整個 stock breakdown 不 mount · 改 render「AI 還沒給結論」empty state
- `DailyPartialState` 允許 mount `rowKind in ['ai', 'fallback']` row 但須清楚標「補資料中」visual signal
- archive timeline 顯示時 legacy row 可保留 historical truth

## 背景

Codex R1 投資 (`.tmp/daily-improvement/codex-r1-pushback.md` §「跨層 contract 漂移點」) 發現：

- 2026-05-13 state contract `docs/specs/2026-05-13-daily-analysis-state-contract.md:199-224` 規定 fallback rows 必須標 `rowKind` 且 UI 必須排除 fallback/error · `validCount > 0` 才 mount stock breakdown
- 現實: `src/lib/dailyAnalysisRuntime.js:2638-2652, 2705-2719, 2762-2811` builder 用 `source`, `aiStatus`, `signalStatus`, `fallbackReason` 等欄位 · 但**沒 `rowKind` 顯式 enum**
- `src/lib/reportUtils.js:268-288` 同樣 missing
- 後果: READY surface 顯示 fallback row · user 誤以為 AI 給判斷 · 報告品質感超差

## 為什麼是 P0 不是 P2

用戶感「收盤分析質量超差」直接根因之一 (假 AI 結論 mount 在 READY)。`StockBreakdownSection.jsx` 1216 行最 user-visible · 修這裡 visible quality 提升最大。

## Migration

`src/lib/dailyReportContract.js` 加 `inferRowKind(row)` helper:

- `row.aiStatus === 'success' && row.signalStatus === 'valid'` → `'ai'`
- `row.fallbackReason || row.aiStatus === 'fallback'` → `'fallback'`
- `row.aiStatus === 'error' || row.parserError` → `'error'`
- 都不是 → `'legacy'`

builder side: `dailyAnalysisRuntime.js` 顯式設 rowKind · 不依賴 inference。

UI side: `StockBreakdownSection.jsx` 新增 `acceptedRowKinds={['ai']}` prop · default `['ai']` for READY · `['ai', 'fallback']` for PARTIAL · 不在 row enum 內就過濾。

## Anti-regression test

```jsx
// tests/components/reports/StockBreakdownSection.test.jsx
it('READY breakdown excludes fallback rows', () => {
  const rows = [{ rowKind: 'ai', ... }, { rowKind: 'fallback', ... }]
  const { queryAllByTestId } = render(<StockBreakdownSection rows={rows} acceptedRowKinds={['ai']} />)
  expect(queryAllByTestId('stock-row')).toHaveLength(1)
})

it('validCount=0 hides stock breakdown entirely in READY', () => {
  const { queryByTestId } = render(<DailyReadyState validCount={0} ... />)
  expect(queryByTestId('stock-breakdown-section')).toBeNull()
})
```

## 影響範圍

- P0-γ: `dailyAnalysisRuntime.js` builder + `reportUtils.js` + `dailyReportContract.js` inferRowKind + `StockBreakdownSection.jsx` filter + tests
- Phase 2 P1-1: 再加嚴格 contract test 覆蓋 producer/consumer

## 違反此 decision

未來 PR 若想 READY mount fallback row · 必先寫 decision 推翻 + 提供 alternative visual signal 讓 user 一眼看出「這不是 AI 結論」。
