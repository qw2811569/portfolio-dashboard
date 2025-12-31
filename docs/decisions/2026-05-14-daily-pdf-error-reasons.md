# 2026-05-14 Daily PDF Error Reasons

**狀態**：✅ 決議 · 2026-05-14
**Owner**：Claude + Codex mutual QA · ship via PR #87

## Decision

daily PDF export `writeDailyPrintPayload` 回 `{id, reason}` 四 reason：`not-printable` / `no-storage` / `quota-exceeded` / `write-failed`；UI 共用 `resolvePdfExportErrorMessage(reason)`，quota 撞牆自動 prune oldest 5 retry 一次。

## Why

原本 3 條 null path 共用「儲存空間暫時不可用」訊息，誤導 user。Adversarial review 在 PR #87 round 2 發現非 quota error 也顯示「已嘗試清理舊資料」是假訊息，因此補第 4 reason `write-failed`。

## How to apply

任何 user-facing error message 分類前先列舉根因，不要把多個根因塞同一訊息。若 UI 文案由多個 caller 使用，先抽共用 resolver，避免 component 和 helper 文案 drift。

違反時 user 會看到系統沒有真的做過的補救動作，debug 也會被錯誤 reason 帶偏。

## 相關

- PR: #87
- Code: `src/lib/dailyPrintPayload.js:31`, `src/lib/dailyPrintPayload.js:612`, `src/lib/dailyPrintPayload.js:640`, `src/lib/dailyPrintPayload.js:669`
