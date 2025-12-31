# 2026-05-15 Ops Alert Notification via GitHub Issue

**狀態**：✅ 決議 · 2026-05-15
**Owner**：Claude + Codex mutual QA · ship via PR #103

## Decision

VM ops alert 走 GitHub Issue auto-open（**not** SMTP / SendGrid / LINE）。`scripts/notify-alert.mjs` 統一 adapter；deep-scan blocksDeploy / server-health 3+ 連續 fail / webhook gate-block 三個來源觸發。Dedupe 由 alert source 的 key 粒度決定；本章用月度 key 或 commit key，避免 24h cooldown 造成同月重複 issue。

## Why

GitHub Token user 已有；user watch 自己 repo → email 通知自動到 Gmail。零外部 vendor、零 SMTP creds、有 issue history audit trail。LINE Notify 2025-03 停用；新 LINE Messaging API 要 channel setup；email API 要 vendor account 跟 API key。GitHub Issue 是最小阻力路徑。

## How to apply

新 ops alert source 都應該 import `notifyAlert` from `scripts/notify-alert.mjs`，**不要** 各自走 SMTP / 直接 fetch GitHub API。Dedupe key 規範：`<source>-<topic>-<YYYY-MM>` 月度去重；若需 finer control 可用 commit-level 或 day-level key。

`GITHUB_TOKEN` 沒設 → log warn + skip（dev local 跑 worker 不該 fail）。production VM 需要透過 `.env.local` 或 systemd `EnvironmentFile` 注入。

`gh issue` 目標 repo 解析順序：先讀 `GITHUB_REPOSITORY`，再 fallback `git remote.origin.url`；不 hardcode repo name。若兩者都失敗，交給 `gh` 從 cwd 推斷並寫 warn。

## 相關

- PR: #103
- Code: `scripts/notify-alert.mjs`、`scripts/deep-scan.mjs`、`scripts/server-health-report.mjs`、`scripts/vm-deploy-webhook.mjs`
- Memory: 本決議覆蓋 SMTP / LINE / SendGrid 方案
