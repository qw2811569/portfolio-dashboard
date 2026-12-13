# Herdr 工作流

> 🜕 **被取代（僅限派工、審查與合併規則）**。見 [2026-12-14-workflow-md-supersedes-pi](./2026-12-14-workflow-md-supersedes-pi.md)。其餘契約與歷史證據保留。

- 日期：2026-11-13(Fri)
- 狀態：本人已核准 APP-3 v3；Q1–Q9 全選 A，Q4 先 A 後 B。
- 規格來源：Herdr artifact `vs-code-herdr-shepherdr-3806` v3（「拍板」「盤點表／P1」「分工」「遷移」）；本票 PD-7 與主責 2026-11-12 補充。
- 本文件記錄已核准規則及取代範圍；M12 合併入口改造與 M13 最後跨模型複審仍是分開的後續任務。

## 互動派工與 Pi（Q1–Q3 A）

> Herdr 當唯一互動派工入口；指揮中心只留 Telegram 手機下單；jcv-work-order 停止 take（自動派工 11-05 已到期）

> Herdr 直接跑（Codex 在 workspace-write 沙箱＋Herdr 權限卡）；秘密改用 herdr-secret；launch-\*.sh 只留給產品程式。風險：agent 若自己讀到 .env 或 gh token，會出現在終端和 ~/.codex/sessions，不會進 git。緩解：finish notes 秘密掃描、.env 不放 worktree

> Pi 直接當 Herdr worker：`--argv` 啟動 pi（`--no-extensions --no-mcp --no-skills`），brief 列准改檔案；reviewer codex 1 輪核對 diff 只動清單內檔案；finish notes 加 `git diff --name-only` 對清單。代價：Pi 有 shell、沒有 Herdr 權限卡（比 Codex 沙箱鬆），不能 resume、不會備援接手；本人 10-06 授權 Pi 時的「無 shell」界線放寬

> P3 正式製作線相關檔案不派 Pi。

第二意見依 P1 盤點表第 7 列：

> 要第二意見用 Herdr helper（`hc run --bg … --label herdr.role=helper`）

## 合併仍走既有入口（Q4 先 A）

> 照舊只走 `npm run pr:merge`（P1 Assistant 依鐵律 4 執行），Herdr 看到 PR 合了自動標 Done；代價：P1 任務不經本人 Accept

改走 B 由 M12 處理；本票不改 GitHub 設定、不改合併工具、不授權 Herdr Accept 直接合併。B 的核准方向：

> 把 pr:merge 的額外檢查改成 GitHub required checks，之後本人按 Accept 由 Herdr 合（它已有 --match-head-commit 並等 checks）

## 審查、交接與接續（P1 盤點表原文）

> 設計／架構：codex 出稿，review on（codex，獨立上下文）、mustFix＝minor、rounds 3。decision 指名要跨模型簽字的才 `--reviewer claude`。分歧大才另開對照任務，再開整合任務 `--after` 兩者。簽字＝`herdr-task reviewed` 紀錄。

> P2：修 bug 的任務 review on（codex 獨立上下文）；同一 class 第二次穿過修法才 `--reviewer claude`。

> L1：可 `--set review=off`。L2：預設 codex 審 1 輪。L3：review on（codex，獨立上下文；review-policy 允許同模型做一般獨立 review）、mustFix＝minor（每一級都修完＝原 10/10）、rounds 3（不收斂就停，＝原『超過 3 輪』停點）。鐵律 17、或本人／decision 指名 Claude 的門才 `--reviewer claude`。Brief 不算 ground truth 照留。

> 本人明說『你們／一起』才開兩個 Herdr 任務（`--agent codex`、`--agent claude`）各自交，再開 codex 整合任務 `--after` 兩者讀原文。Claude 那份的理由：本人要的是兩個不同模型各自的看法。

> worker 做完一件就 ready，不自己接下一件。接下一件由 space 的 Assistant 做：Autopilot 每次醒來照 heartbeat，從 `npm run backlog:status` 挑。真停點照 heartbeat 的 take-over。

> 每週一個 automation 回顧任務（codex 做），讀上週 Done 任務的 details，落地至少一個改進。

> worker 在 ready details 逐條寫 reviewer finding 採納或駁回＋理由。

> worker 回合的最後動作是 `herdr-task ready` 或 status＋提問卡；Assistant 是 `herdr-task progress`。

鐵律 17 仍保留跨模型複審，依 P1 盤點表第 22 列：

> 這類任務必開 review 並 `--reviewer claude`。理由：Codex 與 Pi 同模型，只有 Claude 算非執行模型。

Brief 格式依 P1 盤點表「派工＝主管＋討論」列搬進新 skill `herdr-brief`，入口為 `.claude/skills/herdr-brief/SKILL.md`。

## 資料誠實與共用區塊

P1 盤點表第 32 列的落點採 `CLAUDE.md` 一行 pointer，指向 `scripts/lib/agent-data-integrity-preamble.md`；`AGENTS.md` 同時提供 pointer。Herdr 不注入 preamble，產品程式的 launcher 注入範圍仍見舊 decision。

P1 盤點表第 30 列改用 P2 產生的 Herdr 短區塊。來源為 JAB-5 已合併 PR #65（`03c75a14dc03e0fe7d7412c2d7e20b9991b65ee4`）的 `workflow/AGENTS.shared.md`；使用同提交的 `scripts/sync-work-order-rules.mjs` 產生，只同步本票的 `CLAUDE.md`／`AGENTS.md`，不手改區塊。規則版本為 `JCV-HERDR-20261111-v1`。

## 被取代的舊 decision 與段落

以下僅取代列明的工作流段落；未列出的領域規則、資料誠實、證據契約及具名 Claude／跨模型門保留。Q4 A 不取代 `2026-10-25-optimistic-merge.md` 或既有 exact-head 合併保護。

| 舊 decision 路徑                                                                                                                  | 被取代段落                                                                                                                                | 報告依據與保留邊界                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| [`docs/decisions/2026-10-04-pi-collaboration-entry.md`](./2026-10-04-pi-collaboration-entry.md)                                   | §1 的 MCP pi 必問、唯讀／無 CLI 與舊 launcher 派工入口；§4 對應落點                                                                       | Q3 A；P1 第 7 列（查碼一條依第 3 列保留、同模型一條依 AI_CONTEXT 第 6 列保留）；§2 同模型簽字限制、§3 查碼與資料核對保留 |
| [`docs/decisions/2026-06-13-deep-multi-llm-consensus-protocol.md`](./2026-06-13-deep-multi-llm-consensus-protocol.md)             | §R2–R4、R6、depth test 與適用範圍的固定 sequential／shared doc／逐 agent sign-off；R5 的 10/10/10 門                                      | P1 盤點表第 4、16、21 列；ground-truth 與具體反證保留                                                                    |
| [`docs/decisions/2026-06-04-workflow-discipline.md`](./2026-06-04-workflow-discipline.md)                                         | §1–4、§6–7 的固定三方／指定模型 lane、10/10/10 與互評輪次                                                                                 | P1 盤點表第 16、21、24 列；證據與領域驗收保留                                                                            |
| [`docs/decisions/2026-05-11-mutual-qa-10-10.md`](./2026-05-11-mutual-qa-10-10.md)                                                 | §規則的必須全部 10.0、無上限重審、回頭補歷史分數與 brief 滿分門                                                                           | P1 盤點表第 16 列；Brief 不算 ground truth 保留                                                                          |
| [`docs/decisions/2026-07-26-mutual-review-must-be-mutual.md`](./2026-07-26-mutual-review-must-be-mutual.md)                       | §鐵律的 shared append-only doc 唯一介面與雙向簽字流程                                                                                     | P1 盤點表第 21 列；reviewer 直接讀原文、scope 與反證紀律保留                                                             |
| [`docs/decisions/2026-07-24-backlog-chain-no-stop.md`](./2026-07-24-backlog-chain-no-stop.md)                                     | §四機制與假停信號中的 worker 連續接票、background dispatch／ScheduleWakeup 接力；② 的真停點清單                                           | P1 盤點表第 19 列；接下一件改由 Assistant／Autopilot                                                                     |
| [`docs/decisions/2026-07-24-per-section-trio-retro.md`](./2026-07-24-per-section-trio-retro.md)                                   | §規則的每段落三方 retro 與固定開會節奏                                                                                                    | P1 盤點表第 20 列；歷史 finding-level 對帳等教訓保留                                                                     |
| [`docs/decisions/2026-06-14-debug-protocol.md`](./2026-06-14-debug-protocol.md)                                                   | §3 P2 的固定三方對抗，以及 P3 的三方 10/10 形式                                                                                           | P1 盤點表第 5、16 列；P0／P1／P3 實際驗收／P4／P5 保留                                                                   |
| [`docs/decisions/2026-08-25-turn-contract-stop-veto.md`](./2026-08-25-turn-contract-stop-veto.md)                                 | Herdr worktree 的鐵律 19 收尾與 Stop guard 安裝／terminal reason 要求                                                                     | Q8 A、P1 盤點表第 23 列；Herdr 外的原工具契約保留                                                                        |
| [`docs/decisions/2026-08-23-bridge-dispatch-not-default-local-first.md`](./2026-08-23-bridge-dispatch-not-default-local-first.md) | §1、§4.1 一般互動派工走 launcher／Bridge 的預設入口                                                                                       | Q1–Q2 A；產品程式 launcher 與 VM 隔離契約保留                                                                            |
| [`docs/decisions/2026-05-05-agent-bridge-dogfood-revival.md`](./2026-05-05-agent-bridge-dogfood-revival.md)                       | §S6 的互動任務佇列權威、§S8 與 Canonical runtime contract 的互動派工入口                                                                  | Q1–Q2 A、P1 盤點表第 2、6、8 列；歷史產品功能與 redaction 教訓保留                                                       |
| [`docs/decisions/2026-07-27-agent-brief-preamble-injection.md`](./2026-07-27-agent-brief-preamble-injection.md)                   | §D1–D3 對 Herdr 互動 brief 亦自動注入的適用範圍                                                                                           | Q2 A、P1 盤點表第 32 列；產品 launcher 注入實作、資料誠實五條保留                                                        |
| [`docs/decisions/2026-08-05-trio-consensus-decides.md`](./2026-08-05-trio-consensus-decides.md)                                   | §3.1–3.2 三輪未簽字後仍須裁決、不得問 user 的強制流程，以及 §4 對應自測；§11 對鐵律 9 的「review 超過 3 輪不收斂→開裁決輪、不是停點」修改 | APP-3 P1 第 16、19 列；其餘證據與不可逆操作邊界保留                                                                      |
