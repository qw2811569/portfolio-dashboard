# NOW

Last updated: 2026-09-28（PR-HPI-3g 轉錄 systemd timer source expected 數為 23；「Last Sprint」與「Active Sprints」兩節仍是 2026-05-14 的原文，未重寫）
Last commit topic: Ops chapter A-D · 9 systemd timers · webhook auto-stash + blocksDeploy gate · snapshot fallback hardening

Purpose: one-page current truth for handoff. Keep this under 200 lines; link out instead of copying long histories.

## Last Sprint

> ⚠️ 本節與下方「Active Sprints」是 **2026-05-14** 的原文，2026-08-23 的戳記校正**沒有**重寫它們。當歷史讀，不要當現況。

- **Ops chapter A-D** (2026-05-13~2026-05-14) ops 全綠 12 PR ship · 9 systemd timers · webhook auto-stash + blocksDeploy gate + skip marker · snapshot worker 3 條 fallback path + 1 條 loud-fail guard · PDF export 4 reason 分流 · 12 PR 全 10/10 (含 D1 D2 補 91/92/95 為 10/10)
  - Source spec: `docs/specs/2026-05-13-daily-analysis-state-contract.md`
  - Adversarial audit: `docs/audits/2026-05-14-ops-adversarial-review.md`
  - PR list: #87(PDF) #88(P0-D/P1 VM cron) #89(P2 deep-scan) #90(P0-C source producer) #91-96(webhook 加固 + retry) #97(D1) #98(D2)
- **Recent Sprints**:
  - R31 R29/R30 bug consensus: `docs/audits/2026-04-28-r29-r30-bug-consensus.md`
  - R32 docs cleanup: `.tmp/r32-docs/r32-shared.md`

## Active Sprints

- Dashboard redesign: Round 1-20 multi-LLM 研究 done · spec 草案 in `docs/specs/2026-04-28-dashboard-redesign-spec.md` · decision 草案 in `docs/decisions/2026-04-28-dashboard-redesign.md`
- Runtime sovereignty burn-in: Vercel hosting disconnected 2026-04-28 · VM + nginx + GCS + systemd 為現行 operating model · 「1-2 週 burn-in 後砍 `@vercel/blob` dep」寫於 2026-04 末，**至今未執行**（2026-08-23 實查：`package.json:98` 仍有 `"@vercel/blob": "^2.3.1"`）。而且 `api/_lib/vercel-blob-store.js:8` 把移除條件寫成「K（bigstock GCS migration）complete + 0 vercel primary」——bigstock 是**被棄用**不是被 migrate，那個前置條件依原文永遠不會成立，需要重寫條件而不是等它發生。

## Active VM / Runtime

- Architecture truth: `agent-bridge-standalone/project-status.json`
- Human/AI operating rules: `CLAUDE.md`
- Runtime execution ledger: `coordination/llm-bus/runtime-execution-plan.md`
- Runtime stabilization brief: `coordination/llm-bus/runtime-stabilization-brief.md`
- Current model: each dev VM must be verified as a sovereign full stack with nginx, Agent Bridge, Express API, deploy webhook, 23 systemd timer units source-expected (18 core + 5 FinMind warmers after PR-HPI-3g; source inventory 23 timers／20 services／43 files). This PR did not run the installer, so 23 is not a live claim; live count requires a fresh jcv-dev `systemctl list-timers` receipt. Source of truth is `deploy/install-cron-systemd.sh`. Frontend `dist/` sync alone is not a deployment pass.
- Full-stack verify runbook: `docs/runbooks/vm-full-stack-sync.md`
- Systemd timers per VM: 23 units source-expected（18 core + 5 warmers；live 以 installer 後的 jcv-dev receipt 為準）— inventory 不在本檔複製，source of truth `deploy/install-cron-systemd.sh`，轉錄 `docs/runbooks/vm-full-stack-sync.md` §timers
- Server health report `.tmp/server-health/latest.md` daily 02:00 Asia/Taipei · Deep scan weekly report `.tmp/deep-scan/latest.{json,md}` Mon 02:30 Asia/Taipei
- VM webhook: auto-stash dirty worktree before pull / blocksDeploy gate (P0 → block deploy · `[skip deep-scan]` commit marker bypass) / stash drop after successful deploy.
- `/api/__diag/storage` is token-gated by `STORAGE_DIAG_TOKEN` and must not expose bucket/project/token values or absolute runtime paths.
- VM matrix:
  - `jcv-dev` · `http://34.80.207.76/` · **source clone** `/home/chenkuichen/app/portfolio-dashboard` · **runtime release** `/var/www/app/current`（PM2 三個 app 的 cwd）· **static root** `/var/www/app/current/dist` · GCS primary。（🜕 2026-08-25 更正：原文把 static root 寫成 source tree 的 `dist`，那是 b3b Phase B live cutover（2026-07-21）之前的 topology。source 與 runtime 從那之後是兩個路徑。）
  - ~~`bigstock` · `https://35.236.155.62.sslip.io/`~~ — **已棄用**：2026-05-21 起擱置（在線不同步不寫），2026-07-26 用戶再確認棄用。其「temporary Vercel Blob primary / due 2026-05-15」例外連帶作廢，不要再照它排補 GCS IAM 的工。現行唯一 primary VM 是 `jcv-dev`。
- Vercel: disconnected from active hosting; legacy Blob remains shadow/cold backup。上面那條 bigstock 例外已隨機器棄用而失效，不再是有效的例外。
- nginx invariant: no per-client `limit_req` inside `/api/`; keep rate limits on webhook/internal. Root/Holdings cold-load API burst is product debt, not solved by nginx config.

## Recent Decisions

- [docs/decisions/2026-05-14-ops-deep-scan-report-only.md](./decisions/2026-05-14-ops-deep-scan-report-only.md) — deep-scan 是 VM-first weekly report-only，不自動派工或改檔。
- [docs/decisions/2026-05-14-webhook-blocks-deploy-gate.md](./decisions/2026-05-14-webhook-blocks-deploy-gate.md) — webhook deploy 受 deep-scan blocksDeploy gate 保護，修 P0 時用 `[skip deep-scan]` bypass。
- [docs/decisions/2026-05-14-snapshot-checkpoint-fallback.md](./decisions/2026-05-14-snapshot-checkpoint-fallback.md) — localStorage checkpoint ENOENT/corrupt/missing storage 走 server synthesis；server holdings 空 loud-fail。
- [docs/decisions/2026-05-14-daily-pdf-error-reasons.md](./decisions/2026-05-14-daily-pdf-error-reasons.md) — daily PDF export 分 4 reason，避免 user-facing 假訊息。
- [docs/decisions/2026-05-14-auto-loop-deprecated.md](./decisions/2026-05-14-auto-loop-deprecated.md) — `scripts/auto-loop.sh` 保留但禁用，改用 report-only deep-scan。
- `docs/decisions/2026-04-25-vercel-full-decoupling.md` — VM/GCS/systemd replaces Vercel as active platform.
- `docs/decisions/2026-04-24-runtime-status-file-policy.md` — generated status JSON and data coverage snapshots must not become manual docs.
- `docs/decisions/2026-04-28-dashboard-redesign.md` — dashboard redesign draft decision; use with the 2026-04-28 redesign spec.
- `docs/decisions/2026-05-01-events-auto-validated-not-user-reviewed.md` — 事件漲跌由知識庫與收盤價 lifecycle 自動驗證；UI 不要求使用者先手動復盤。
- `docs/decisions/index.md` remains the full decision log.

## Open Questions（**user 拍板等級** · LLM 不能自決）

**Active debt list**: `docs/status/active-debt-2026-04-28.md` (R139-R141 sprint trail merged · 4 ship blockers · 5 follow-ups · backlog · R147 6 carry-over)

R31+ ship blockers (from active-debt-2026-04-28.md · 都需要 user/owner 拍板):

- **Q06 / M-U3 driving oracle**: real-device manual gate vs Playwright sim — pick one, signoff docs must align
- **Route-shell contract**: docs say "limited" but trade route still live-write — pick one
- **Holdings multi-level filter + detail pane (R141 #3)**: 4th time slipped past spec — must split to R141b filter / R141c pane
- **Release docs SHA refresh**: signoff/v1/cross-browser-matrix were stale at `509c3df`, refreshed by R32 to `30b5ae2` ✅

**R32 docs scope · LLM 已決定**：

- ✅ `coordination/llm-bus/board.md` 保留（scope = LLM coordination ephemeral · 跟 NOW.md sprint sticky 互補不重疊）
- 🜕 `docs-site/` **後來在 R32 R12 退役**（原記錄寫「仍在跑」）：`docs-site/`、`build-docs-state.mjs`、`sync-state.sh`、`launch-docs-site.sh` 全部搬進 `docs/archive/2026-Q2/`，本檔取代它
- ✅ `portfolio-spec-report/` HTML portal 已 archive（無 launch task / VSCode task / package.json 引用 · 6 個 portal HTML 移到 `archive/2026-Q2/spec-report-publish/`）· `pages/*.html` + `assets/` 保留（render scripts 用）

## How To Run

- Local app: `npm run dev` then open `http://127.0.0.1:3002`
- Local verification: `npm run verify:local`
- Server access and env setup: `docs/SERVER_ACCESS_GUIDE.md`
- One-minute setup: `docs/QUICK_START.md`

## How To Dispatch Agents

- Startup required reads: `CLAUDE.md`, `memory/MEMORY.md`, `agent-bridge-standalone/project-status.json`, `agent-bridge-standalone/data/tasks.json`（**runtime artifact · 可能 absent before first dispatch · 沒檔 = 視為空 queue**）（2026-05-05 改路徑 · 舊 `coordination/llm-bus/agent-bridge-tasks.json` 已 deprecated · 詳 docs/decisions/2026-05-05-agent-bridge-dogfood-revival.md S6）, `docs/decisions/index.md`, `docs/audits/INDEX.md`
- Do not dispatch from archived docs unless an active index points there for historical evidence.
- Generated runtime artifacts are not planning truth: status activity JSON and data coverage snapshots should be ignored for strategy unless a current decision says otherwise.

## Indexes

- Canonical docs: `docs/CANONICAL-INDEX.md`
- Audits: `docs/audits/INDEX.md`
- Decisions: `docs/decisions/index.md`
- Current live work log: `docs/status/current-work.md`
