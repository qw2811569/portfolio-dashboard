# 2026-05-14 Snapshot Checkpoint Fallback

**狀態**：✅ 決議 · 2026-05-14
**Owner**：Claude + Codex mutual QA · ship via PR #88/#92/#98

## Decision

snapshot worker 對 local checkpoint 採 **3 條 fallback path（ENOENT / corrupt JSON / missing storage key → server synthesis）+ 1 條 loud-fail guard（synthesized 但 server holdings 空 → 不寫 manifest）**。

## Why

ops 不該對 user 隱藏 data-loss state。空 holdings 寫成 empty manifest 會 silent 污染下游 daily-snapshot consumer，讓資料遺失看起來像乾淨快照。

## How to apply

任何 checkpoint / payload 載入 helper 必須有 schema guard。ENOENT / corrupt JSON / missing storage key 三條 fallback path 都要明確走 server synthesis；synthesized 但 server holdings 空是一條 loud-fail guard，不准寫 manifest、不准 silent 通過。

違反時會把「缺資料」偽裝成「空資料」，後續 restore drill 只能看到已污染的 manifest。

## 相關

- PR: #88, #92, #98
- Spec: [2026-05-13 daily analysis state contract](../specs/2026-05-13-daily-analysis-state-contract.md)
- Code: `agent-bridge-standalone/workers/snapshot-worker.mjs:321`, `agent-bridge-standalone/workers/snapshot-worker.mjs:343`
