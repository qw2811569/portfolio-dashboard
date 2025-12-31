# Decision · failed daily report 改 tag · 不從 history drop

**Date**: 2026-05-29
**Status**: ✅ 決議
**Owner**: Claude × Codex
**Charter**: `.tmp/daily-improvement/claude-r2-charter.md` Phase 2 P1-2

## 決議

`analysisStatus === 'failed'` 的 daily report 處理：

- ✅ **寫入** local state · history · cloud (per existing `useDailyAnalysisWorkflow.js:1416-1433`) · 保留 debug 能力
- ✅ **打 tag** `_diagnosticOnly: true` 或 `historyVisibility: 'diagnostic'` (具體 field name R1 定)
- ❌ history selector / archive timeline / Waiting state archive recovery / "看完整昨日分析" CTA **預設排除**這些 tagged report
- ✅ UI 加「顯示 failed 紀錄」toggle (位於 archive timeline 區域 · 預設關閉) · 開啟才看得到 diagnostic-only entry
- ✅ Latest report selector: 排除 `_diagnosticOnly: true` · 拿真實 latest succeeded

## 背景

Codex R1 投資建議 P0-2「stop failed report polluting history/cloud as usable archive candidates」(`.tmp/daily-improvement/codex-r1-pushback.md` §「Producer-side drift」)。Claude R2 charter Pushback 3 提風險：「用戶可能想看 failed 紀錄做 debug · 不是純 polluting」。

折衷 = tag-not-drop:

- producer 不改 (不丟資料)
- UI selector 預設過濾 diagnostic
- 提供 toggle 看 diagnostic (rare path for debug)

## 為什麼這 decision 不在 P0 而在 P1

P0-α/β/γ/δ 4 個 PR 已是 visible UX fix · 用戶感受改善已多。P1-2 是 data layer harden · 加 toggle UI 是新 component design · 不適合塞 P0。

但 decision 必先文件化 · 避免 P1-2 PR brief 時又重提 Codex R1 的「silent drop」走錯方向。

## Migration

`src/lib/dailyReportRuntimeSelection.js`:

- 加 `excludeDiagnostic: boolean = true` selector option
- 預設過濾 `_diagnosticOnly: true` entries
- archive timeline UI 加 toggle 後傳 `excludeDiagnostic: false`

`src/hooks/useDailyAnalysisWorkflow.js:1416-1433`:

- failed report 寫入時加 `_diagnosticOnly: true` 標記

UI:

- `DailyArchiveTimeline.jsx` 加 toggle 「顯示 failed 紀錄」(default off · sticky to localStorage user pref)

## Anti-regression test

```jsx
// tests/lib/dailyReportRuntimeSelection.test.js
it('default selection excludes diagnostic-only entries', () => {
  const reports = [{ id: 'a', _diagnosticOnly: true, ...}, { id: 'b', ...}]
  const selected = selectLatestReport(reports)
  expect(selected.id).toBe('b')
})

it('archive timeline default omits diagnostic entries', () => {
  const { queryByTestId } = render(<DailyArchiveTimeline reports={...} />)
  expect(queryByTestId('archive-entry-failed-a')).toBeNull()
})
```

## 影響範圍

- P1-2: tag-not-drop implementation + UI toggle
- archive UI surface 不破現有 happy path

## 違反此 decision

未來 PR 若想 silent drop failed report · 必先寫 decision 推翻 + 證 user 不需要 debug 能力 (e.g. 已有 separate diagnostic surface)。
