# Decision · 開盤前收盤分析保留昨日 + deep-scan pre-market window guard

**Date**: 2026-05-29
**Status**: ✅ 決議
**Owner**: Claude × Codex
**Charter**: `.tmp/daily-improvement/claude-r2-charter.md` Phase 1 P0-δ
**User reference**: 2026-05-29 user 原話「除非到早上開盤，否則開盤前的收盤分析應該保留昨天的，這之前不是討論過了」

## 決議

### Daily page WAITING state behavior

- **09:00 Asia/Taipei 開盤前** · `MorningNoteSection` + 「昨日 daily report」由 canonical `DailyWaitingState` 直接 render · 不走 `DailyReportPanel.jsx:1713-1714` legacy fallback exclusive 持有
- `DailyWaitingState` 新增 `morningNote` prop · 由 Panel 從 runtime selection 傳入
- 既有 `yesterdayReport` + archive recovery block 行為不變 · 仍然顯示「看完整昨日分析」action

### Deep-scan classifier

- 若 finding 為 `morning-note-status` 且 `marketDate === today (TPE)` 且 `now < 09:00 TPE` 且 API fallback message 含「今天還沒到開盤時間」→ **不標 P1** · 改標 `pre-market-temporal` info-level (不參與 `blocksDeploy` gate)
- 09:00 後仍 missing → 維持 P1
- 此 guard 與 `agent-bridge-standalone/ops-snapshot.mjs` schedule-aware freshness 同源精神

## 背景

2026-05-29 04:25 TPE deep-scan 跑時 morning-note API 自己標：「`今天還沒到開盤時間 · 09:00 開盤後會有早盤摘要`」 · 但 deep-scan classifier 不認得 pre-market window · 仍標 P1。

同時 `DailyWaitingState` 已有 yesterdayReport prop · UX 規格已對齊 (per `docs/audits/2026-05-10-0505-daily-drawer-spec-alignment.md` D0) · 但 `MorningNoteSection` 只 mount 在 `DailyReportPanel.jsx:1713-1714` legacy fallback · canonical waiting state 拿不到 morning note · user 看到一頁感覺「資料缺失」。

兩個 bug 同源：**pre-market 規格沒對齊** · 必須一起修。

## 為什麼 09:00 是 cutoff

- TWSE 開盤 09:00 TPE
- morning-note API 自己 hardcode 「09:00 開盤後會有早盤摘要」message
- 既有 systemd timer `jcv-morning-note.timer` Mon-Fri 08:30 TPE 跑 · 08:30 cron 已啟動 generation · 09:00 開盤後 snapshot 才齊
- buffer: 09:00 cutoff 給 morning-note worker 30 min 完成

## 影響範圍

- P0-δ: 改 `DailyReportPanel.jsx` 傳 morningNote 進 DailyWaitingState · 改 `DailyWaitingState.jsx` 接 prop · 改 `scripts/deep-scan.mjs` 或 classifier 加 pre-market guard
- 文件加 deep-scan rule

## 違反此 decision

未來 PR 若想再讓 deep-scan 標 morning-note pre-market 為 P1 · 必先寫新 decision 推翻 + 提供 alternative UX 不讓 user 看到「資料缺失」(因為 pre-market 09:00 前 morning-note 不存在是 design intent · 不是 incident)。
