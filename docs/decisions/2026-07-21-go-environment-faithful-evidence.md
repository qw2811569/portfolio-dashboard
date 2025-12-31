# infra/deploy/env 的「10/10 / GO」必須附 environment-faithful 反證（鐵律 8）

- **日期**：2026-07-21 升級（第 2 次崩潰 · PR #818）· 2026-07-26 自 claude.md 遷出成 canonical
- **狀態**：✅ 生效中 · 層1 一行版在 `CLAUDE.md` §鐵律 8 · memory `feedback_go_needs_environment_faithful_evidence`
- **罰則**：違反 = Scorecard 扣 0.5，且退回補 live evidence 再 GO

## 歷史教訓

- **2026-07-10**：10 個 PR 全 10/10、app 401-broken 6 天沒人發現。
- **2026-07-21**（B3-b）：三方 10/10 後 live 連爆 5 bug——reload-cwd `startOrReload` 不換 pm_cwd、EXIT-trap-on-clean-exit、public manifest 0600/401、CI 讀 live v2 marker、spare-port 缺 `cd $REL`。

同一 Goodhart：10/10 只量 **diff-level code correctness**，對 infra/deploy **必要但完全不充分**。

## 規則（碰 deploy / VM path / cron / nginx / PM2 / storage-adapter / CI-runner-coupled 的改動）

- **三層 GO**：`GO-static`（diff/unit/type）→ `GO-replay`（真 binary + production-derived config/UID/path/process-lifecycle 的 negative control，**mutate 前必跑**）→ `GO-mutate`（才碰 live）。**無 replay evidence = 只能標 static GO，不得授權 live mutation。**
- **雙軸計分**：Code Correctness + Live-Readiness（dry-run evidence / env topology map / "what breaks only at runtime?"）。任一軸 < 8 不 ship。無 live evidence 的 10/10 = **8/10-static**。
- **methodology tag**：reviewer score 附 `live-ssh`/`static-diff`/`stale-tree`；stale-tree 降權。trio gate = 「≥1 live-ssh 10 + ≥1 adversarial-static ≥8」，非三個口頭 10。
- **execution charter + 單一停點**：GO 時寫明已授權 steps / 可接受 downtime / rollback budget / 唯一停點（不可逆 · rollback 失敗 · scope 外 mutation · 證據矛盾）。落 charter 內就繼續，**reversible 已授權 step 不重談授權**。
- **只跑 content-addressed 已審 artifact**：拋棄已審 script 手動重打 = operator drift（`cd $REL` 就這樣掉的）。必 manual → 先 bundle 成新 artifact + diff + 另一 lane 核對。
- **verify oracle 從封存 live baseline 產生**，非硬編碼 HTTP 200（健康 baseline 是 401 就用 401）。
- **env-dependent failure 先畫 source-of-state**（env→default path→host identity→owner）再談 attribution；禁未確認 topology 就喊「pre-existing / test-pollution」。
