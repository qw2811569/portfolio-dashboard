# Runbooks 索引

**用途**：long-lived 操作 SOP（不是一次性 sprint trail）。每份 runbook 應該支援「半年後新人照著跑」。
**Updated**：2026-09-13(Sun)

## 命名規則

```
docs/runbooks/<topic>.md
```

不用日期前綴（per `docs/audits/INDEX.md` 整體 doc 規則表）。runbook 跟 sprint / decision / status 不同，是「持續可用的操作」。

## 現有 runbooks

- [vm-release-retention.md](./vm-release-retention.md)：#1270 第一包唯讀成功次序 planner、缺件保留與封存 baseline 驗證；尚未接實際 cleanup。

- [merge-queue-main-health.md](./merge-queue-main-health.md)：固定 main SHA 的便宜 gate、兩層 queue 接線、MAIN_RED／UNVERIFIED 與救援。

- [missing-data-sink-ratchet.md](./missing-data-sink-ratchet.md)：#1124 PR-1a NOT GATING 債報表；可信 base 診斷，F-4／未知來源／Claude 全表核對完成後才接 strict。

- [dispatch-disk-gate.md](./dispatch-disk-gate.md)：派工前容量門檻、可調參數、量測路徑與程序外驗收。

- [shared-research.md](./shared-research.md)：共用研究 packet、原窗口與來源、跨產品 consumer、Mac→VM 發布及驗收邊界。

| Runbook                                                                  | 狀態           | 摘要                                                                                                                                                                                                    |
| ------------------------------------------------------------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [agent-mode-session-wedge.md](./agent-mode-session-wedge.md)             | 🟢 active      | Claude agent-mode stdio 權限請求因前端未 attach 而永久掛起時的唯讀診斷、exact child 備份／SIGTERM／完整性驗證，以及外部 Codex CLI 繞道                                                                  |
| [restore-drill.md](./restore-drill.md)                                   | 🟢 active      | T64 restore drill / rollback test / MDD recovery + O03 monthly rehearsal · 含逐步 SOP + decision tree                                                                                                   |
| [restore-drill-log.md](./restore-drill-log.md)                           | 🟢 active      | 每次 restore drill 完跑 append 一段 evidence row（template 在檔內）· 配合 `restore-drill.md` 使用                                                                                                       |
| [rbac-manual-verification.md](./rbac-manual-verification.md)             | 🟢 active      | Verify `admin` / `user` claim resolution + cross-portfolio 403 leak check · 手動 RBAC verification SOP                                                                                                  |
| [vm-full-stack-sync.md](./vm-full-stack-sync.md)                         | 🟢 active      | push / mirror 後驗雙 VM frontend + API + pm2 cwd + storage policy + nginx `/api/` posture                                                                                                               |
| [qwen3-6-plus-call.md](./qwen3-6-plus-call.md)                           | 🟢 active      | Ad-hoc 呼叫 `qwen3.6-plus` + CLI 0.17.1 · DashScope curl + tool-access path · 替代 deprecated qwen-plus-direct-call (2026-06-09 22 fabrication 後遷移)                                                  |
| [qwen-plus-direct-call.md](./qwen-plus-direct-call.md)                   | 🟡 deprecated  | OLD `qwen-plus-2025-07-28` snapshot · audit trail only · 用 qwen3-6-plus-call.md 取代                                                                                                                   |
| [stacked-prs.md](./stacked-prs.md)                                       | 🟢 active      | 上游 squash 合併後 stacked PR 的連鎖 restack：用 `gh stack rebase`（自動切 `--onto`），不要手動算上游最後一個 commit。含 `link` 納入既有 PR、推之前先確認哪層真的動了、以及三方判定不採用的四個替代方案 |
| [visual-regression-gate.md](./visual-regression-gate.md)                 | 🟡 CI 驗收待補 | Visual workflow 的 PR base/head 回歸範圍、WebKit 環境根因、真瀏覽器反證、已授權 WebKit 擴充與原生套件計畫 gate                                                                                          |
| [self-hosted-runner-maintenance.md](./self-hosted-runner-maintenance.md) | 🟢 active      | jcv-dev runner `Set up runner` 全紅（disk guard 罰單）的唯讀診斷、maintenance lease（停 service→重驗→刪 checkout→df≥low-water→撕罰單→witness）、不動清單、已知 guard 缺口（#1137）                      |
| [webhook-deploy-diagnostics.md](./webhook-deploy-diagnostics.md)         | 🟢 active      | webhook 沒 auto-deploy 三層診斷 (URL old IP / nginx path mismatch / secret value mismatch) + manual deploy fallback                                                                                     |

## Archived

歷史 runbook 已歸檔到 [`docs/archive/2026-Q2/runbooks-history/`](../archive/2026-Q2/runbooks-history/)：

- `vm-https-setup.md` — 一次性 jcv-dev VM HTTPS 啟用 SOP（已 done · 不需重跑）

## 開新 Runbook 前必做

1. 先 grep 這份 INDEX · 看同 topic 有沒有現存
2. 若是一次性操作 / sprint trail → 應該寫到 `docs/status/` 或 `docs/decisions/`，不是 runbooks
3. 若會 recurring（每月 / 每季 / 每次 release）→ runbook · 必含 evidence template

## 跟其他類別的差別

- **Runbook**：long-lived 操作 SOP · 半年後仍可用
- **Decision**：拍板紀錄 · 為何做 X 不做 Y
- **Spec**：要做什麼 / 怎麼做 · implement contract
- **Audit**：找問題報告 · 多 lens 列發現
- **Status**：階段性 handoff / 工作交接（短命）
