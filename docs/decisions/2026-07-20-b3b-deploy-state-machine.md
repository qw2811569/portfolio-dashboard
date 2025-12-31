# B3-b · VM webhook deploy state machine（durable + commit-aware verify + real atomic + rollback）

- **Date**: 2026-07-20
- **Status**: LOCKED（deep-consensus: Codex R1 live 勘查+設計 · Qwen R1 交叉詰問 · Claude R2 origin/main 仲裁）
- **Governs**: `scripts/vm-deploy-webhook.mjs`、`scripts/vm-atomic-deploy.sh`、`deploy/pm2-ecosystem.config.cjs`、jcv-dev VM nginx/PM2/sudoers
- **Full 勘查+設計+交叉詰問**: `.tmp/b3b/design.md`（Codex 唯讀 SSH 勘查 303 行 + Qwen cross-exam）

## 問題（root · 實地 SSH 勘查定案）
jcv-dev webhook auto-deploy **現在沒卡**（2026-07-20 09:18 勘查：最新 main SHA 已上線、API /healthz 相符、worktree 乾淨、stash 0）。歷史系統性 jam 真兇是 **webhook 自己 reload 自己**（awaited PM2 reload 含 webhook → SIGINT 殺掉 orchestration 中段；baseline 870 starts/0 successes/323 stashes）——**已修**（origin/main awaited reload 用 `PM2_SERVICE_TARGETS` 排除 webhook + detached self-reload；現 36 successes）。root-owned `.bak` 擋 stash 只是一次歷史事件（2026-07-11），非現況。

**真正待修（3 缺陷 · 都是根因級誠實/保險問題）**：
1. **state 不持久**：deployment counter/active/queue 只在 RAM，webhook self-reload 就清空（success 記在 self-reload 前，新 process 空白 `deployment #1`）。出事只能人工拼 log。
2. **宣告成功前沒驗證**：webhook 看 PM2 `online`（uptime 0s）就記 success，**不 poll 新 worker /healthz 確認 `gitCommit==targetSha`**。
3. **「atomic」release 是 theater**：複製到 `/var/www/app/current/dist` 但 jcv-dev nginx 實際服務 repo `dist/`（`nginx-jcv-https.conf:44`）；PM2 API cwd 也是 mutable repo。→ swap 非 traffic atomicity、rollback 非真。

## 決議：durable state machine（§6 全文在 design.md）

### state（9）
`idle → pulling → building → swapping → reloading → verifying → idle`；失敗支 `→ failed`/`→ recovering`（pre-swap 清 staging retry；post-swap 還原 previousVerifiedRelease + reload + verify）。`idle` 帶 `lastVerifiedSha`/`lastOutcome`；`pendingSha` 存在時 `idle → pulling` auto-transition（同一 write-ahead transaction）。

### 9 hard gates（Claude 仲裁後 · root-cause scorecard）
| gate | 性質 |
|---|---|
| #1 durable single-flight lock + pendingSha coalesce | 根因（RAM chain 不 durable）|
| #2 write-ahead transition（temp-write + **`fs.fsyncSync` 顯式** + atomic rename；monotonic guard）| 根因（Qwen 2d：Node writeFileSync 不 fsync）|
| #3 **isolated build checkout/release**（不在 mutable runtime repo build）| **根因** — 消滅 stash/root-bak 整類 |
| #4 **real live target**（nginx root 走 verified release；PM2 stored `pm_cwd`/`pm_exec_path` 固定 literal `/var/www/app/current`，activate 前以 `pm2 jlist` preflight）| **根因** — 讓 atomic 首次有意義並擋 reload-cwd drift |
| #5 **commit-aware health**（poll loopback+public /healthz，require manifest-derived `gitCommit==targetSha` + `realpath(releasePath)==realpath(expectedRelease)` + 新 PID/start-time + route health + static manifest SHA + 跨 min_uptime≥30s；HTTP 200 非 500）| 根因 |
| #6 auto rollback（pre-swap 失敗不動 live；reload/verify 失敗還原 previousRelease+verify；restore 前 require previous dir + `.jcv-release-manifest.json`；**bound：per-run rollback≤1、per-hour≤2、rollback verified 後停不重試**）| 根因 |
| #7 honest side effects（success/deploy-history append **移到 verify 後**；nginx sync 必需則失敗要 fail/recover，選配則 warning+degraded 非純 success）| 根因 |
| #8 no arbitrary stash → **根治=v2 isolated checkout（runtime repo 不參與 build，dirty 無所謂）；dormant legacy 保留 origin/main 的 stash 自癒（Qwen Phase-A QA B1 仲裁：dormant refuse 會斷自癒破壞「不改行為」，且沒修根因——dormant 還在用 runtime repo build，stash 仍必要）** | root cause 在 v2 |
| #9 每個 sudo 用 `sudo -n` + preflight command set | hardening |

## Ground-truth 仲裁（Claude 對 origin/main 驗證 · 修正 Qwen stale-tree）
> ⚠️ Qwen 從主 checkout（`fix/podcast-signal-momentum-rerating` @47394e52，落後 595 commits）grep → 1a 誤報。以 `git show origin/main` 為準：
- **Qwen 1a（CRITICAL「repo PM2_ONLY 仍 broken，merge regress」）= 駁回**：origin/main awaited reload 用 `PM2_SERVICE_TARGETS`（排除 webhook）+ 明文「Never include this webhook in an awaited PM2 command」（`vm-deploy-webhook.mjs:380-388`），**self-reload 修復已在 origin/main**。降級為 **A0：Phase A 前 SSH 比對 VM live webhook 檔 == origin/main**（若 VM 曾被 hot-patch 超出 main 才需 port 回 repo；否則無事）。
- **Qwen 1b = 確認**：origin/main `nginx-jcv.conf`（bigstock）root=`/var/www/app/current/dist`；`nginx-jcv-https.conf`（jcv-dev）root=repo dist。**bigstock 是 Phase B nginx 改的 proven 範本**。
- 2a-2d/3/4b/5/7 = 接受。

## Phase 計畫（A 安全 repo · B 危險 live · 都做）

### A0（prereq）
SSH 唯讀比對 VM live `vm-deploy-webhook.mjs` == origin/main（確認無 out-of-git hot-patch）。

### Phase A（repo · 低風險 · 可測不碰 live）
durable state（`/var/lib/jcv-deploy/` state.json + runs.jsonl + OS lock + release manifest with artifact hashes）、isolated build checkout、commit-aware verify、auto rollback、honest side-effects、`sudo -n`。
- **A 自 deploy 安全（Qwen 4b · CRITICAL）**：A merge 會 self-deploy 新 webhook。**feature flag `/var/lib/jcv-deploy/v2-active`（B install 才建）**：無 marker → 新 webhook **fallback 現行 proven deploy path**（保留現在 work 的行為）+ 只寫 durable state 供觀測；有 marker → 走新 release-model。cold-start 無 state dir → graceful idle。
- test（Codex list + Qwen 補）：transition table、crash-inject after each side-effect、**rsync killed mid-copy（partial release manifest 不 advance）**、**webhook killed during verifying（resume 不 reset）**、stale lock takeover、two rapid pushes、SHA mismatch、network-fail during install（building retry）、disk-full、build-fail-before-swap、reload-fail、verify-fail、rollback-verify、**cold-start 無 state dir**、**feature-flag absent → legacy path**、**PM2 online 但 API 500**、**bigstock-mode release path 整合**、**self-deploy regression（repo broken PM2_ONLY 會殺 orchestration 的 mutation test）**、fail-on-revert。

### B-pre（app-compat repo patch · 已完成 · dormant · 零 live 變更）
PM2 cwd 改到 verified release **前置**：把 jcv-api / Agent Bridge 的可變 data/cache/lock/workspace/env 路徑外部化，讓 v2 release-cwd 生效時**使用者資料不會每次 deploy 漂走**。
- API 19 store + cron-lock 走共用 `resolveStorageLocalDataDir`（無 env → legacy `cwd/data`，byte-identical；`STORAGE_LOCAL_DATA_DIR` → source/data）；每個 store 專屬 override（`CLOSE_PRICE_DATA_DIR` 等）precedence 保留。
- Knowledge POST 寫入走 `WORKSPACE_ROOT`；Agent Bridge tasks/local-activity/dispatch 走 `AGENT_BRIDGE_DATA_ROOT`；Bridge 從 `DEPLOY_ENV_DIR` 載 `.env.local`（skip 已存在非空 env，token 不被 clobber）。
- `pm2-ecosystem.config.cjs`：release env 注入 `STORAGE_LOCAL_DATA_DIR`/`AGENT_BRIDGE_DATA_ROOT`/`WORKSPACE_ROOT`/`VM_PROJECT_PATH` = source repo；legacy（cwd=source）路徑身分不變。
- 三方 QA 10/10/10（Codex build 自對抗抓 3 spec gap · Claude origin/main 獨立驗 override/subdir/test-teeth · Qwen R2 9 向量 file:line + live probe + E2E）。
- **follow-up（gate：必在 B-2 建 v2-active marker 前 land）**：`api/_lib/storage-divergence-log.js` 的 `DEFAULT_DIVERGENCE_LOG_DIR` 仍 `__dirname/../../logs`（release-relative），release 模式會 per-deploy 漂。修法需 writer(`appendStorageDivergenceMetric`)+reader(`api/__diag/storage.js`)**一起**走 `WORKSPACE_ROOT/logs`（否則 diag 讀錯 dir）+ teeth test（diag 讀得到 release 寫的 log）。診斷 log 非使用者資料、drift 低衝擊，且 v2 marker 未建前**零 live 曝險**，故拆獨立 focused PR，不塞進 B-pre 弄髒已 clean 的 QA diff。

### Reload-cwd defect + C1 修法（gate #4 補強）
VM ground truth（2026-07-21）：PM2 **6.0.14**、Node v20.20.2，三個 app 全為 `fork_mode`；既有 process table 的 `pm_cwd` 是 repo-specific，legacy dist-only release 沒有 `.jcv-release-manifest.json`，不能拿來做 runtime baseline。Fork `startOrReload` 是 restart，不宣稱 zero-downtime；本修不改 `exec_mode`。

缺陷是 PM2 對同名 existing app 做 `startOrReload` 時只 merge env/raw config，不重新 resolve stored `pm_cwd`/`pm_exec_path`。C1 把兩種 identity 拆開：`DEPLOY_REPO_DIR` 是 immutable `RELEASE_ROOT`，供 `VERCEL_API_ROOT`、`EXPECTED_REPO_DIR`、webhook `.env.local`/atomic script/ecosystem 使用；`DEPLOY_RUNTIME_DIR` 是 stable `/var/www/app/current`，只供 PM2 `cwd`/`script`。因此 swap 後的新 fork 會重新經 symlink 進 candidate，但持續讀檔/動態 import 仍 pin 在同一 immutable release，避免 mixed-release。

Agent Bridge 另有 PM2 wrapper main-entry guard：PM2 env 的 `pm_exec_path` 保留 literal `/current`，但 Node ESM `import.meta.url` 是 real release path；兩者必須以 `realpath` 比 identity，不能只用 `path.resolve` 比字串，否則 bridge 會誤判為 test import 而不 listen。

Routine deploy/rollback 保留 `startOrReload`；每次 activate 前先查 `pm2 jlist`，三 app 的 stored runtime keys 不等於 literal `/current` 就 pre-swap fail，不自動 delete/start。一次性 B-2 cutover 才由 operator 逐 app delete+start，webhook 最後處理；刪 webhook 前必讀 durable journal/state，確認最後狀態 terminal/idle，任何 non-terminal run 都 abort。三 app 驗完才 `pm2 save` 與建立 marker。B-2 同時把 VM `pm2 --version` 記錄到 `<stateRoot>/pm2-version.txt`，必須是 contract pin `6.0.14`。

Health identity 在 process boot 讀 `<cwd>/.jcv-release-manifest.json`；manifest 存在時 `APP_BUILD_SHA`/`GIT_SHA` 只能空白或等於 manifest SHA，否則 fail-closed。`/healthz.cwd` 保留診斷用，verify 只信 manifest-derived `gitCommit` 與兩側 canonicalized `releasePath`。Rollback 在任何 restore 前另驗 previous directory 與 canonical manifest；缺失時 durable `rollback.status=blocked`、`reason=previous release missing`，不碰 current。

Real-PM2 test pin 在 `tests/integration/PM2_PINNED_VERSION`，以 `RUN_PM2_INTEGRATION=1` opt-in、獨立 `PM2_HOME`/port、`finally` delete+kill；先重現 release-specific A→B 的 stale cwd，再驗 `/current` A→B 與 B→A rollback。先不設 merge gate，連續五次綠後再升 gate。Contract/unit tests 只能擋 ecosystem/env/order drift；PM2 daemon behavior drift 只能由這個 integration suite 擋，兩者不是替代關係。

### Phase B（VM live · 高風險 · 每步授權 + rollback ready · 嚴格 10/10/10）
每步 staged + `nginx -t` + `curl 127.0.0.1` 驗 + `.bak` 即時 rollback：
1. **nginx root** jcv-dev → verified release（**port bigstock nginx-jcv.conf**；驗 try_files/index.html、/assets immutable cache、ACME /var/www/letsencrypt 不受影響）。
2. **PM2 cwd** → C1 stable `/current` model（先記錄 PM2 6.0.14 pin + durable idle，建立 full manifest baseline；逐 app cutover，webhook 最後，驗 stored keys/OS cwd/manifest health 後 `pm2 save`）。
3. 建 `v2-active` marker 啟用 release-model。
4. **release cleanup 移到 verify 後**（現 `vm-atomic-deploy.sh:37-47` 在 copy/swap 後即 prune）。
5. **sudoers 縮 NOPASSWD:ALL → allowlist = 最後一步**，前置 2 週觀測收集實際 sudo 指令。

## Sign-off
- Codex R1：live 勘查（唯讀 SSH，推翻 root-bak 假設，定位 3 缺陷）+ state machine 設計 + 9 gates + A/B 拆分 + live 風險。
- Qwen R1：交叉詰問，7/9 gate 認證根因、#8 band-aid 收斂、5 保留（1a stale-tree 駁回、fsync/feature-flag/PM2-cwd-inventory/gate#8 接受）+ 10 個補充 test。
- Claude R2：origin/main 仲裁（駁 1a、確認 1b）、鎖 9 gates + phase 計畫 + A 的 feature-flag 安全中間態。

## 執行狀態 — 全部 LIVE 完成（2026-07-21）

> 詳細現場 log 見 memory `project_b3b_deploy_state_machine_phase_status`。此節記錄 canonical outcome。

**Phase A / B-pre / divergence-log**：merged + dormant（marker 未建前 legacy byte-identical）。PR #806/#808（state machine）、#809（B-pre app-compat）、#811（divergence-log DI）、#810（附帶 asOf flake）。

**reload-cwd 根因修 + first-release bootstrap**：
- #812 — reload-cwd 缺陷根治（C1）。ecosystem 拆 `RELEASE_ROOT`（code identity：literal release）vs `PM2_RUNTIME_ROOT=DEPLOY_RUNTIME_DIR`（=`/var/www/app/current`：cwd/script）。PM2 `path.resolve` 存 literal `/current` symlink → 每次 respawn re-resolve 到新 release。gate #5 硬化：`resolveRuntimeReleaseIdentity` 讀 `.jcv-release-manifest.json` targetSha + fail-closed if `APP_BUILD_SHA`≠manifest；`/healthz` 回 releasePath/gitCommit。real-PM2 6.0.14 integration test（negative control 重現原 bug）。
- #813 — `scripts/vm-seed-baseline-release.mjs`（chicken-egg bootstrap：v2 gate 要 PM2 已在 `/current`）。`prepare`（isolated `git clone --no-local` exact-SHA → build → atomic prepare → manifest → full-app-tree parity）+ `seed-verified`（idle-guard CAS 寫 `lastVerifiedSha` = 第一次 v2 rollback anchor）。marker=`/var/lib/jcv-deploy/v2-active`（existsSync，boot 讀一次）。

**Phase B live cutover — DONE**：
- **B-1**（nginx root → `/var/www/app/current/dist`）：改前驗 `current/dist`==repo/dist full-tree byte-identical（零 user-visible 變更）。site 401/asset 200。
- **verify-auth（#814）**：commit-aware verify fetch public `/release-manifest.json`。nginx `location = /release-manifest.json` + `= /healthz` 加 `auth_basic off`（app `location /` 仍 Basic auth 鎖）。選 (c) nginx 放行、非 (a) verify 帶 creds——「with-auth 403」證明是 routing contract 非驗證問題。
- **manifest-perms（#815）**：`writeReleaseManifest` public `dist/release-manifest.json` → `mode 0o644`（nginx www-data 可讀）；canonical `.jcv-release-manifest.json` 仍 `0o600`。**CI 曾 15 fail** = self-hosted runner 在 jcv-dev VM、cutover 開的 live `v2-active` marker 讓 webhook legacy 測試被導 durable path → test pin `DEPLOY_V2_MARKER` 隔離（記入 memory `project_ci_self_hosted_on_jcv_dev_vm`）。
- **B-2 commissioning**：`seed prepare` 從 3d8fa93 build 乾淨 baseline（0644 manifest + parity）→ 重置卡住 durable state → `ln -sfnT` repoint `/current` → `startOrReload --update-env`（mirror `releaseEnv`）→ `seed-verified`（rollback floor）。首次 STEP8 由 pre-fix webhook orchestrate 而寫壞 manifest → 根因 = 讓 webhook 先跑 fixed code，故先 re-cut baseline 再 deploy。
- **STEP8 首個真 v2 webhook deploy — GREEN**：本地 HMAC 簽 fresh-UUID push POST → webhook（fixed, v2-active）跑完整 pipeline `idle→pulling→building→swapping→reloading→verifying→idle`，`outcome=succeeded / verified=3d8fa93 / err=None`。`/current`→webhook 自主 build 的新 release `d995d409-…-3d8fa93`；PM2 3 app cwd=`/current`；`/healthz` git=3d8fa93；public manifest **200** served_sha=3d8fa93；manifest 644 / canonical 600；site 401 / asset 200。**完整 atomic rollbackable release model live 證明。** GitHub→VM webhook 已 wired（#815 merge deliveryId 觸發過）→ 下次 merge main 自動走此 path。

**唯一剩項**：B-tail — sudoers `NOPASSWD:ALL` → allowlist narrow（前置 ~2 週 sudo 指令觀測後，deferred）。

**教訓**：live commissioning 抓到 code-review + `bash -n` + 三方 GO 都沒抓到的真缺陷（EXIT-trap-on-clean-exit、spare-port 缺 `cd $REL`、public manifest auth/perms 兩層 blocker、self-hosted-runner marker pollution）。印證 memory `feedback_code_audit_alone_misses_live_bugs`。
