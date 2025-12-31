# 2026-05-14 Auto Loop Deprecated

**狀態**：✅ 決議 · 2026-05-14
**Owner**：Claude + Codex mutual QA · ship via PR #89/#97

## Decision

`scripts/auto-loop.sh` 從 functional script 改成 deprecation stub：保留檔案，但輸出 `[DEPRECATED]` banner 到 stderr 並 `exit 1`。

## Why

原 `auto-loop.sh` probe Vercel URL（已棄）並 auto-dispatch Codex 修，違反 VM-first report-only 紀律。保留 stub 可以保留 git history 與 caller 線索，同時讓任何殘留 invocation 立刻 fail loud。

## How to apply

任何 `[DEPRECATED]` stub script 必須：

- 保留檔案，不直接刪掉 history anchor
- shebang 後立刻進入 deprecation path 並 `exit 1`
- banner 寫到 stderr
- tests/scripts/deep-scan.test.js 有 source-level + behavior-level 雙測試鎖

違反時舊 automation 可能無聲復活，重新觸發 auto-dispatch 或非 VM probe。

## 相關

- PR: #89, #97
- Spec: [2026-05-13 daily analysis state contract](../specs/2026-05-13-daily-analysis-state-contract.md)
- Code: `scripts/auto-loop.sh:2`, `scripts/auto-loop.sh:7`, `tests/scripts/deep-scan.test.js:200`
- 替代品: `scripts/deep-scan.mjs`
