# 2026-05-14 Ops Adversarial Review

**日期**：2026-05-14
**Lens**：Claude adversarial × 12 ops PR
**狀態**：🟢 12 PR 全 10/10 收口

## 1. Session 概覽

本 session 目標是把 ops 健康與 VM 自治補成 current truth：收盤分析狀態契約落地、9 個 systemd timers、VM-first report-only health scans、webhook deploy gate、snapshot checkpoint fallback、daily PDF export error reason 分流。

PR 列表：

- #87 — daily PDF export error reasons + quota retry
- #88 — P0-D/P1 VM cron timers + server-health report-only + snapshot fallback
- #89 — P2 deep-scan VM-first report-only + `auto-loop.sh` deprecation
- #90 — P0-C source producer fix
- #91 — webhook auto-stash dirty worktree + deep-scan blocksDeploy gate
- #92 — corrupt checkpoint fallback
- #93 — deep-scan retry 15s × 3 attempts
- #94 — webhook deep-scan path observability + stash-fail edge test
- #95 — webhook listen guard under PM2 fork mode
- #96 — webhook `DEEP_SCAN_REPORT` env var observability
- #97 — D1 webhook stash drop + skip marker + listen test repair
- #98 — D2 snapshot checkpoint schema fallback

Source spec: [2026-05-13 daily analysis state contract](../specs/2026-05-13-daily-analysis-state-contract.md)

## 2. Adversarial Findings Per PR

### PR #87 · PDF error reason

Initial brief treated unknown write errors as `quota-exceeded`. Claude adversarial review challenged the brief itself and caught that the UI would falsely tell users the app had cleaned old data for non-quota write failures. Fix: add `write-failed`, keep quota prune retry only for real quota errors, and route UI text through `resolvePdfExportErrorMessage(reason)`.

Evidence: PR [#87](https://github.com/qw2811569/portfolio-dashboard/pull/87) · merge `0356e98` / head `7128a30` · key code `src/lib/dailyPrintPayload.js:622`, `src/lib/dailyPrintPayload.js:665` · tests `tests/lib/dailyPrintPayload.test.js:595`, `tests/lib/dailyPrintPayload.test.js:681`.

### PR #91 · webhook gate

The first pass protected deploys with `blocksDeploy`, but adversarial review found two self-inflicted risks: auto-stash could accumulate indefinitely after successful deploys, and stale reports could permanently self-block a repair. D1 fixed stash drop after success and added `[skip deep-scan]` bypass for repair commits.

Evidence: PR [#91](https://github.com/qw2811569/portfolio-dashboard/pull/91) · merge `c2ec6ca` / head `b2bf503` · gate code `scripts/vm-deploy-webhook.mjs:151`, auto-stash `scripts/vm-deploy-webhook.mjs:230` · regression tests `tests/scripts/vmDeployWebhook.test.js:95`, `tests/scripts/vmDeployWebhook.test.js:138`, `tests/scripts/vmDeployWebhook.test.js:163`.

### PR #92 · checkpoint fallback

The corrupt JSON guard covered syntactic corruption, but not valid JSON with the wrong shape. That would let a checkpoint without `storage` proceed until a later consumer failed unclearly. D2 added schema guard for missing / invalid `storage` and forced server synthesis.

Evidence: PR [#92](https://github.com/qw2811569/portfolio-dashboard/pull/92) · merge `dd5022e` / head `95b2a2b` · corrupt JSON test `tests/workers/snapshot-worker.test.js:358` · schema gap closed later by D2 test `tests/workers/snapshot-worker.test.js:476`.

### PR #95 · listen guard

The listen-guard test was effectively no-op under the relevant PM2 fork-mode path. D1 repaired the test so it proves the env-var guard path instead of only asserting a happy import.

Evidence: PR [#95](https://github.com/qw2811569/portfolio-dashboard/pull/95) · merge `8bc227d` / head `c218911` · fixed guard `scripts/vm-deploy-webhook.mjs:366` · repaired listen-guard test proves real `ECONNREFUSED` at `tests/scripts/vmDeployWebhook.test.js:314`.

## 3. D1 #97 + D2 #98 修補

D1 (#97):

- webhook deploy drops the specific auto-stash after successful deploy
- failed deploy preserves the stash for manual recovery
- `[skip deep-scan]` bypass skips gate evaluation only for explicit repair commits
- listen-guard test now covers the PM2 fork-mode path

Evidence: PR [#97](https://github.com/qw2811569/portfolio-dashboard/pull/97) · merge `3ffc816` / head `969666e` · stash drop test `tests/scripts/vmDeployWebhook.test.js:95` · skip marker test `tests/scripts/vmDeployWebhook.test.js:205` · real listen-guard `ECONNREFUSED` test `tests/scripts/vmDeployWebhook.test.js:314`.

D2 (#98):

- `loadLocalStorageCheckpoint` treats missing `storage` as invalid checkpoint shape
- ENOENT / corrupt JSON / missing storage all fall back to server synthesis
- server synthesis with empty holdings fails loudly with `missing required artifact: .tmp/localstorage-backups/latest.json is missing and server holdings are unavailable`
- no empty manifest is written for unavailable holdings

Evidence: PR [#98](https://github.com/qw2811569/portfolio-dashboard/pull/98) · merge `59410c0` / head `4c86339` · missing storage fallback test `tests/workers/snapshot-worker.test.js:476` · server-holdings loud-fail test `tests/workers/snapshot-worker.test.js:578`.

## 4. Learning

Brief 內容不算 ground truth。主管 brief 是初步判斷，不是 authoritative spec。Codex 與 Claude review 都必須 challenge brief 本身的決定；PR #87 的 `write-failed` reason 就是這條紀律的直接產物。

Mutual QA must hit 10/10 across correctness, regression-safety, and coverage before LGTM. 9.99 仍表示有已知 gap；已 merge 的低於 10 round 也要回頭補到滿分。

## 5. Followups Still Open

- blocksDeploy gate consumer escalation: blocked deploy should surface in the owner-facing channel, not only webhook logs
- deep-scan retention: define how many historical `.tmp/deep-scan` reports to keep
- blob adapter migration: burn-in 後移除 remaining Vercel Blob fallback / shadow paths
- partial-write docs: document what happens if snapshot writes some but not all artifacts
- logrotate: add rotation policy for server-health / deep-scan / webhook logs

## 相關 Decisions

- [Ops deep-scan report-only](../decisions/2026-05-14-ops-deep-scan-report-only.md)
- [Webhook blocksDeploy gate](../decisions/2026-05-14-webhook-blocks-deploy-gate.md)
- [Snapshot checkpoint fallback](../decisions/2026-05-14-snapshot-checkpoint-fallback.md)
- [Daily PDF error reasons](../decisions/2026-05-14-daily-pdf-error-reasons.md)
- [Auto-loop deprecated](../decisions/2026-05-14-auto-loop-deprecated.md)
