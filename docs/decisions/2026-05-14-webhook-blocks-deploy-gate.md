# 2026-05-14 Webhook Blocks Deploy Gate

**狀態**：✅ 決議 · 2026-05-14
**Owner**：Claude + Codex mutual QA · ship via PR #91/#97

## Decision

VM webhook deploy 前讀 `.tmp/deep-scan/latest.json`；`summary.blocksDeploy === true` 就 block，commit message 含 `[skip deep-scan]` 可 bypass；報告 > 168h 視為 stale ignore，missing file 視為 first run / fresh VM skip。

## Why

P0 健康問題不該被 auto-deploy 覆蓋。修 P0 的 PR 自己也需要 bypass 機制，否則 gate 會把修 gate 或修 P0 的 deploy 永遠卡住。

## How to apply

修 deep-scan flagged 的 P0 問題時，commit message header 加 `[skip deep-scan]`。其他情況靠 weekly deep-scan 自然 refresh；不要把 stale report 當永久 deploy block，也不要把 missing report 當錯誤。

違反時可能出現兩種事故：P0 被新版部署覆蓋，或修 P0 的 PR 被舊 report 自封死。

## 相關

- PR: #91, #97
- Spec: [2026-05-13 daily analysis state contract](../specs/2026-05-13-daily-analysis-state-contract.md)
- Code: `scripts/vm-deploy-webhook.mjs:137`, `scripts/vm-deploy-webhook.mjs:212`
