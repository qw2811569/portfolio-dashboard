# NOW

Last updated: 2026-12-08（W2-4：更正唯一正式主機為 mac-mini、GCP VM 已停機；拔除 `@vercel/blob` 強相依、修正 `NODE_ENV=production` 判斷、下架過期 `docs/gemini-research/` 讀取、`notify-alert.mjs` 補 Telegram 通道）
Last commit topic: W2-4 · formal store decoupling, NODE_ENV=production runtime guard, Telegram alert channel, mac-mini topology truth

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
- Runtime sovereignty & mac-mini formalization (2026-12-08):
  - Vercel hosting disconnected 2026-04-28；舊 GCP VM（`jcv-dev`、`jcv-code-dev`、`34.80.207.76`）與 `bigstock` 皆已停機退役。**現行唯一正式主機為 `mac-mini`**。
  - W2-4 完成程式端去 Vercel Blob 強相依：`collect-daily-events` 與 `snapshot-portfolios` 移除 `BLOB_READ_WRITE_TOKEN` 硬檢查並切往正式 store（`gcs`／`local`）；`api/_lib/singleton-store.js` 於 `NODE_ENV=production` 未設 `STORAGE_PRIMARY_*` 時顯式 fail-closed（`STORAGE_PRIMARY_NOT_CONFIGURED`），不再靜默退回 `'vercel'`；`api/_lib/local-env.js` 與 `api/_lib/ai-provider.js` 修正 `NODE_ENV=production` 判斷（不讀 `cwd/.env.local`、不吃 `ANTHROPIC_VM_KEY_FALLBACK`）；下架過期靜態 `docs/gemini-research/`（2026-04-10）讀取（`/api/gemini-research` 回 410）；`scripts/notify-alert.mjs` 補齊獨立於 `GITHUB_TOKEN` 的 Telegram 告警通道（`TELEGRAM_BOT_TOKEN`／`TELEGRAM_CHAT_ID`）。
  - `package.json` 仍暫留 `"@vercel/blob"` 供舊備援路徑與測試契約參考，待 mac-mini 正式 store 完成非本人組合切換驗證與冷備份後再行移除。

## Active Host / Runtime

- Architecture truth: `agent-bridge-standalone/project-status.json`
- Human/AI operating rules: `CLAUDE.md`
- Runtime execution ledger: `coordination/llm-bus/runtime-execution-plan.md`
- Runtime stabilization brief: `coordination/llm-bus/runtime-stabilization-brief.md`
- **唯一正式主機：`mac-mini`**
  - **正式運行根目錄**：`/Volumes/JCV-Projects/runtime/portfolio-dashboard/`（由 HA 依 `DEPLOY.md` 執行發版、環境設定與 launchd 服務重啟）
  - **舊 GCP VM 狀態**：`jcv-dev`（`34.80.207.76`）、`jcv-code-dev` 與已棄用之 `bigstock` 皆已停機，不再作為正式或備援主機。
  - **每日排程狀態（待本人決定）**：原 GCP VM 上由 `deploy/install-cron-systemd.sh` 管理的 23 支 systemd timer（18 支核心排程 + 5 支 FinMind warmer）目前尚未在 mac-mini 啟用；可復活清單與建議去留列於 `DEPLOY.md`，待本人決定後再另行建立 mac-mini 排程。
- Full-stack verify runbook (historical VM reference): `docs/runbooks/vm-full-stack-sync.md`
- 原排程時間參考（目前皆待 `mac-mini` timer 復活後才恢復定時執行）：`jcv-server-health` daily 02:00 Asia/Taipei（`.tmp/server-health/latest.md`）、`jcv-deep-scan` Mon 02:30 Asia/Taipei（`.tmp/deep-scan/latest.{json,md}`）
- `/api/__diag/storage` is token-gated by `STORAGE_DIAG_TOKEN` and must not expose bucket/project/token values or absolute runtime paths.
- Vercel: disconnected from active hosting; legacy Blob token 不再為 `collect-daily-events` 與 `snapshot-portfolios` 的必要前提（切換 `demoinsider` 等非本人組合前須先依 `DEPLOY.md` 驗證正式 store 完整落檔並保留冷備份）。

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
