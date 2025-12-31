# 2026-05-14 Ops Deep Scan Report Only

**狀態**：✅ 決議 · 2026-05-14
**Owner**：Claude + Codex mutual QA · ship via PR #89

## Decision

deep-scan 改為 VM-first、report-only、weekly Mon 02:30；不自動派工、不自動改檔、不自動 deploy。

## Why

原 `auto-loop.sh` 會 probe Vercel URL 並 auto-dispatch Codex 修，造成失控派工 chain。VM 已是 first-class runtime，所有 ops 自掃只該寫健康報告，再由人或 PR 流程決定後續修補。

## How to apply

任何「自掃 / monitor / 健診」要 schedule 進 systemd 之前，必須先確認：

- probe target 是 VM URL
- report-only，輸出到 `.tmp/<tool>/latest.*`
- 無 git commit / push / pm2 restart / deploy 副作用
- 有 forbidden-string grep test 防止回退到 Vercel probe 或 auto-dispatch

違反時不准接進 timer；先改成 report-only wrapper。

## 相關

- PR: #89
- Spec: [2026-05-13 daily analysis state contract](../specs/2026-05-13-daily-analysis-state-contract.md)
- Code: `scripts/deep-scan.mjs:8`, `scripts/deep-scan.mjs:411`, `scripts/auto-evolve.sh:16`, `scripts/auto-loop.sh:7`

## Retention (2026-05-15 補)

- deep-scan + server-health both prune dated reports older than 90 days.
- Env override: `DEEP_SCAN_RETENTION_DAYS` / `SERVER_HEALTH_RETENTION_DAYS`.
- `latest.{json,md}` is never pruned because only dated `YYYY-MM-DD.{json,md}` names match retention.
- Retention unlink failures only log warn and do not block report writing.
- Code: `scripts/deep-scan.mjs:pruneOldDatedReports`, `scripts/server-health-report.mjs:pruneOldDatedReports`.
