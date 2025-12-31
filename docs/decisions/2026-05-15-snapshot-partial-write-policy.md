# 2026-05-15 Snapshot Partial-write Policy + Manifest Completeness Contract

**狀態**：✅ 決議 · 2026-05-15
**Owner**：Claude + Codex mutual QA · ship via PR #TBD

## Decision

snapshot worker 寫 N 個 artifact + 1 個 manifest 是 **all-or-nothing** 契約：

1. Producer：manifest 永遠帶 `status: "complete"` + `expectedLaneCounts`，只在所有 artifact 成功寫入後才 write。
2. Consumer (restore script)：read manifest 後立刻 validate `status === "complete"` + `expectedLaneCounts` match `files` actual count，不 match 直接 reject restore。
3. Failure path：catch block 包成 best-effort，`markCronFailure` 失敗不阻擋 local alert，local alert 失敗也不阻擋原始 error propagate。
4. **Orphan artifact cleanup 留 followup** (low priority)：失敗 retry 後寫成功的 N 個 artifact 若最終整包 abort 會變 orphan in storage，目前沒 cleanup 機制。`api/__diag/storage` count 會略漂浮但功能不影響。

## Why

trace 發現 partial-write 三個 silent 風險：

1. orphan artifact 累積。
2. consumer 信 partial manifest 當完整。
3. failure marker outage 蓋掉原始 error。

`status` + `expectedLaneCounts` 是最小成本契約，consumer reject 是最強保護。

## How to apply

任何新 producer/consumer 對 multi-artifact bundle 都該採同 pattern：

- Producer write artifacts → build manifest with `status: "complete"` + counts → write manifest atomically last。
- Consumer load manifest → validate completeness contract → reject 或繼續。
- Failure path 用 best-effort wrap，原始 error 必 propagate。

違反時：partial manifest 進 prod → consumer 不知是壞檔 → 下游污染。

## Followup

Orphan cleanup 先不進本 PR。daily snapshot 目前每日一次；只有「artifact 寫成功後，後續 artifact 或 manifest 最終 3 次 retry 仍失敗」才會累積 orphan。以每日一次估算：

- 每週：常態 0；若 storage outage 命中 partial-write failure，約每次 outage 1 到數十個 orphan，取決於失敗點。
- 每月：常態 0；若每月 1 次 partial outage，約 1 到數十個 orphan。
- 每年：常態 0；若每季 1 次 partial outage，約數個到數百個 orphan。

回頭做 cleanup 的觸發點：`api/__diag/storage` snapshot lane count 明顯漂浮、restore rehearsal 連續遇到 orphan noise、或 storage 成本 / list latency 可觀時。

## 相關

- PR: #TBD
- Code: `agent-bridge-standalone/workers/snapshot-worker.mjs:buildSnapshotManifest`、`scripts/run-monthly-restore-rehearsal.mjs:validateManifestCompleteness`
