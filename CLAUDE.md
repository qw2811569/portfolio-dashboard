# Claude Rules — 持倉看板（層1 · auto-load 索引）

**三層 authority**：本檔（auto-load：路由 + 鐵律 + gotcha）→ `docs/decisions/`（規則契約全文 + 歷史教訓）→ `.claude/skills/`（操作流程，觸發載入）。規則全文以 pointer 指向的 canonical 為準；本檔與 canonical 衝突時，canonical 贏。外部工具 scaffolding 文件不適用本專案。

**引用本檔請用 semantic 名稱（如「鐵律 6」「§盤後新鮮度」）+ decision doc 路徑；禁止 `CLAUDE.md:行號` 式引用**（行號非 API，會漂）。

最後更新：2026-11-27（同步新流程：Pi 套 Claude 當助理、Pi 套 Codex 當執行者、Codex 只讀審查，合併前先 `gh pr update-branch`）

---

## 🚀 Session 開頭先讀（每次 session 都做；規則不能靠記憶）

1. `docs/NOW.md` — sprint snapshot（first-read since R32）
2. `agent-bridge-standalone/project-status.json` — 9 tab + roadmap + 分工
4. `docs/decisions/index.md` — 已決議索引（防重開舊題）
5. `docs/audits/INDEX.md` — audit 統一入口
6. 本檔與 user-level auto memory（`~/.claude/projects/<slug>/memory/MEMORY.md`）都自動載入，不必另讀；repo 內 `memory/` 是 2026-04-13 前的歷史筆記（gitignored），不是現行記憶
7. `docs/audits/2026-07-project-backlog/README.md` — ⭐ 待修 bug backlog 唯一權威（別問用戶「還有什麼 bug」、別靠記憶）

Runtime 健康接著看（runtime artifacts·本機可能 absent·由 VM timer 產出）：`.tmp/server-health/latest.md` · `.tmp/deep-scan/latest.{json,md}`。
子目錄 INDEX：`docs/specs/` `docs/runbooks/` `docs/release/` `docs/research/dashboard-redesign/` 各有 `INDEX.md`。

---

## 📍 情境觸發（做 X 前先讀 Y）

- 資料誠實鐵律 → 先讀 `scripts/lib/agent-data-integrity-preamble.md`（Herdr 不注入 preamble）。Herdr 工作流與舊決策取代範圍：`docs/decisions/2026-11-13-herdr-workflow.md`。
- **開新討論前** → grep `docs/decisions/index.md`。有 decision → 遵循或寫「推翻」文件；沒有 → 討論完回寫 decision + 更新 index。
- **寫 SA/SD / product spec / scope outline 前**（討論中順手列 outline 也算）→ 跑 `spec-preflight` skill。兩個必跑 probe：`grep -rn "name:" src/lib/portfolio* src/seedData*`（每個 account 可能是獨立 persona）+ `grep -o "panelKey: '[a-z]*'" src/components/AppPanels.jsx | sort -u` + `grep -o "k: '[a-z]*'" src/lib/navigationTabs.js | sort -u`（真實頁面數）。preflight 未完成就先補齊；scope 須涵蓋既有主 feature、persona、頁面與互動，缺項先修正。違規處置依全文：`docs/decisions/2026-07-25-sa-sd-spec-preflight.md`。
- **改 src/components/ 或 src/pages/ UI 前** → `ls docs/design-handoff/*/project/v2/*-DESIGN-LOCK.md` 找對應 LOCK（沒有 = 先寫 LOCK 才能改）；reply 引用契約段落**原文 quote**；改完 `npx vitest run tests/design-fidelity/<page>` 必綠。違規處置依全文：`docs/decisions/2026-06-11-design-fidelity-gate.md`。
- **改任何有時間性資料的頁面前**（chips/daily/holdings/news/dashboard/events/research/watchlist/morning-note）→ 盤後工具鐵約 R1-R6：R1 今天沒完整快照 → 退回上一完整交易日；R2 只給盤後完整資料；R3 必標 `截至 X/XX`（共用 `<AsOfLabel>`，禁自己 `new Date()`）；R4 只有真正零歷史才空狀態（缺今天資料禁「資料更新中」類文案）；R5 單一 calendar authority（`resolveLastTradingDayKey`（`src/lib/market.js`）+ `readLatestAvailableSnapshot` walk-back（`api/_lib/snapshot-walkback.js`）；禁新增 `todayStorageDate()` 當顯示日）；R6 fallback 必誠實標示來源日。review UI PR 自問：今天缺資料是退回上一交易日、還是顯示空/今天日期？後者退回。全文：`docs/decisions/2026-06-14-post-close-data-freshness-contract.md`。
- 設計／架構：codex 出稿，review on（codex，獨立上下文）、mustFix＝minor、rounds 3。decision 指名要跨模型簽字的才 `--reviewer claude`。分歧大才另開對照任務，再開整合任務 `--after` 兩者。簽字＝`herdr-task reviewed` 紀錄。
- **用戶說「debug」或收到 bug 回報** → Debug Protocol P0-P5：P0 先重現症狀才准診斷 / P1 根因非症狀（file:line + 真資料；有掛且可用時，定位先走 codebase-memory）/ P2：修 bug 的任務 review on（codex 獨立上下文）；同一 class 第二次穿過修法才 `--reviewer claude`。 / P3 lived-experience 驗收（真裝置含 375px + 產出物用眼睛看）/ P4 反模式掃描（mock 冒充真資料等）/ P5 新型教訓 capture。範本 `docs/templates/debug-dispatch-brief-template.md`；全文 `docs/decisions/2026-06-14-debug-protocol.md`。
- **碰 deploy / VM path / cron / nginx / PM2 / storage-adapter / CI-runner** → 鐵律 8（見下）。
- **上游 squash 合併後要 restack stacked PR** → `gh stack rebase`（自動切 `--onto`），禁手動算上游最後一個 commit；推之前先比 `git rev-parse <branch>` 與 `origin/<branch>` 確認哪層真的動了（中間層可能正在被 review，force-push 會作廢對方跑到一半的複驗）。全文：`docs/runbooks/stacked-prs.md`。
- **派工** → 依 `/Volumes/JCV-Projects/tools/PI-WORKFLOW.md` 頂部角色分工及 §1–2：助理（Pi 套 Claude）先複述需求，將施工單放 `/Volumes/JCV-Projects/tools/briefs/<repo>-<票號>.md`，以 `hc run … pi --provider openai-codex` 開可見的執行終端。一票一終端、一獨立 worktree，不共用主 checkout。自 2026-11-27 起，本決策優先於本檔及生成區塊內牴觸的 Herdr 派工、審查與合併規則。取代範圍：`docs/decisions/2026-11-27-pi-workflow.md`。
- **查程式碼／除錯**（有掛且可用的 codebase-memory-mcp 時）→ 圖譜「零呼叫者／不存在」結論須另以 `git grep` 與相關 source 核對當值傳遞、間接呼叫及子程序入口；查無字串不等於不存在。全文：`docs/decisions/2026-10-04-pi-collaboration-entry.md`「程式碼定位」節。
- **說「現在開始做 Podcast／現在開始做Podcast」或「錄完了該收尾」，以及做《韭菜之聲》Podcast／EP／音檔／逐字稿／Notion 上架／圖卡／短影音** → `podcast-episode` skill。兩句自然口令分別走錄前與錄後雙模型 lane；先讀 private self-media 的 audience/tone canonical 與 episode brief，canonical 不存在就 fail closed，禁套全域舊四段模板。
- **接手** → 先讀該票施工單，再用 `hc read <終端>` 核對現況、停點和 `DONE <PR 網址>`，並讀 `docs/status/current-work.md`。不確定知識庫狀態 → `docs/AI_COLLABORATION_GUIDE.md`；動 src/components 前 → `docs/conventions.md` + charter（見 gotcha 節）。

---

## 🔥 鐵律（違反過 ≥1 次的高成本規則；歷史教訓見各 decision doc）

2. **一次只做一件事**：bug fix commit 不夾 feat；「順便加 X」→ 停，記到 `project-status.json` 的 improvements。（教訓：132517f 一 commit 兩件事）
3. **三個 fix 沒解決就停**：fix-on-fix 第三次失敗 → STOP，從頭讀 code path 找根因。（教訓：禾伸堂 saga，根因在 STOCK_META hardcoded alert）
4. **Push 與合併紀律**：本 repo 是 GitHub Free 私有 repo，無法開啟分支保護，設定 ruleset 會回 `403`；仍一律走 PR，不直推 main。一票一 PR；執行者實跑測試，先 `git push -u origin HEAD`，再 `npm run pr:create`，回報 `DONE <PR 網址>`，**不自行合併**。**main 紅燈時暫停一般合併，直到 main 恢復綠燈**。助理合併前必須先 `gh pr update-branch <N>` 更新到最新 main；有更新就 `npm run pr:ci -- --pr <N>` 重跑完整 CI 並等全綠。同一 SHA 的必要 CI 檢查全數 `completed/success`、必要簽字完成後，L1／L2 小改免 Codex 審查，L3 須確認最終 head 的審查 0 blocker／0 major；助理用 `gh pr merge <N> --squash --match-head-commit <sha>` 合併。head 變動就停下重驗；缺 checks、取消、跳過或逾時不算綠。main-safety 不裝，不用舊 merge／queue／batch 入口；權限被擋或 main 紅燈的交接見 `docs/decisions/2026-11-27-pi-workflow.md`。gh 先 `command -v gh` 確認 host 上的執行檔。合併觸發 CI + jcv-dev webhook deploy（bigstock 已擱置·不 mirror）；合併後須依新決策讀回 `release-manifest.json` 的 `targetSha`，確認等於 squash 合併後的 SHA。正式機操作寫單交 MacBook Home Assistant，VM 驗證沒 `verify:vm:fullstack` script output 就不算完成（`docs/runbooks/vm-full-stack-sync.md`）。
5. **React/runtime/router 改動要瀏覽器驗**：`verify:local` 必要不充分；用任務的 herdr-browser 真頁面點過，截圖放 proof。（教訓：useNavigate 無 Router context crash，unit mock 抓不到）
6. **只讀審查**：L1／L2 小改免 Codex 審查；L3 由助理收獨立 Codex 審查（`codex exec -s read-only … </dev/null`），末行 `VERDICT: <n> blocker, <n> major, <n> minor`。有 blocker／major 就交回同一執行終端修。第二輪後若還有 blocker，停下回報使用者；若只剩 major、沒有 blocker，回修後自動進第三輪，不用先問。第三輪仍有 blocker／major，停下交使用者決定，不合併。鐵律 12 的逐條採納或駁回及理由，Pi 流程改記在 PR 內文，不用 `ready details`。鐵律 17 及本人／decision 指定的跨模型門仍由助理（Claude）讀最終 diff 簽字，不能用 Codex 審查抵充。Brief 不算 ground truth。
7. 本人明說『你們／一起』才開兩個 Herdr 任務（`--agent codex`、`--agent claude`）各自交，再開 codex 整合任務 `--after` 兩者讀原文。Claude 那份的理由：本人要的是兩個不同模型各自的看法。
8. **infra/deploy/env 的 GO 必附 environment-faithful 反證**：三層 GO（static → replay → mutate；無 replay evidence 不得授權 live mutation）；雙軸計分（Code Correctness + Live-Readiness，任一 < 8 不 ship；無 live evidence 的 10/10 = 8/10-static）；reviewer 附 methodology tag（live-ssh / static-diff / stale-tree）；GO 時寫 execution charter + 單一停點；只跑 content-addressed 已審 artifact；verify oracle 從封存 live baseline 產生。缺少所宣告 GO 層級要求的證據，就不得宣告該層級；違規時依原契約補 live evidence 並滿足該層級驗收後，才能重新 GO，不因此取得未授權的 live 操作權。其餘違規處置依全文：`docs/decisions/2026-07-21-go-environment-faithful-evidence.md`。
9. 執行者一票交付後不自行接下一件；下一張由助理確認授權、寫施工單並另開終端。助理用 `hc read <終端>` 追蹤進度；有實際停點就交代原因和續做位置。
10. 每週一個 automation 回顧任務（codex 做），讀上週 Done 任務的 details，落地至少一個改進。
11. **Semantic-class closure gate**：修「錯誤數值/文案印給使用者」類 finding，動手前必填五欄（INVARIANT / DISCOVERY / SURFACES / BOUNDARY_MATRIX / MUTATION_EVIDENCE），任一空白 = NOT DONE 不得 merge。DISCOVERY 錨點必須語法型（貼 rg output，「沒有其他 surface」無 grep = 無效聲明）；mutation 測試須還原 pre-fix 變紅才算 tooth；每關一個 class 留一支 `check:*` gate；實作者不得自證，mutation 證據由另一方驗。全文：`docs/decisions/2026-07-25-semantic-class-closure-gate.md`。
12. worker 在 ready details 逐條寫 reviewer finding 採納或駁回＋理由。
13. **不叫用戶操作瀏覽器 / devtools**：持倉資料問題走程式正規流程重現，禁叫 user 開 Console 貼指令。
14. **A/B level 決策不問用戶**：LLM 間能決議的自己決、寫 decision、執行；只在 spec 歧異 / 商業判斷 / 不可逆才問。程式碼問題直接開 multi-LLM round 找共識，分歧才問。

15. **確定性重複流程進 runner**：輸出若由輸入完全決定且會再跑，做成一支可重跑指令**並接上 CLI／CI／timer**；不派 LLM 照散文 SOP 操作（散文 SOP＝延後的決策，每跑一次付一次；工具存在≠工具會跑）。全文：`docs/decisions/2026-07-28-mechanical-work-needs-a-runner.md`。

16. **事故修法要有端到端 witness；證據型態要匹配 claim 型態**：動態 claim（會不會跑／可不可達／會不會清）必須從被測程序**外**觀察，source assertion 只能補充定位；expected 永不從 actual 的來源取；清理要在它要清理的那個失敗模式裡也跑得到（`afterAll` 只能是 fast path）；tracked 產出物換一個乾淨 root 重生要 byte-equivalent；同一 semantic class 連續兩次穿過修法＝停下重審模型，不是再加一條窄 gate。全文：`docs/decisions/2026-07-31-incident-fix-needs-end-to-end-witness.md`。

17. **破壞性裁決必須跨模型複審**：delete disposition，以及任何**作為刪除依據**的 `SUPERSEDED`／`COVERED` 判定 → merge 或刪除前必經**非執行模型**複審。執行者是 Pi 套 Codex，跨模型複審由助理（Pi 套 Claude）讀最終 diff 並簽字；同模型獨立審查和修正輪（Xb）都不算。receipt 缺 `cross_model_review` 欄＝fail closed。（教訓：13 包裡唯一跨模型審查的那組被挖出 3 個真缺陷，而唯一實際執行的刪除零跨模型審查。）全文：`docs/decisions/2026-08-08-destructive-verdicts-and-verifier-environments.md`。
18. **驗證者的環境要有 manifest**：驗證在 repo 外環境跑（venv／node_modules／容器）→ 交付必附該環境 freeze（`pip freeze`／`npm ls --all`），缺檔視同未交付。**所有 gate 都讀 repo 狀態，沒有 gate 讀驗證者環境**——venv 住在 gitignore 的 `.tmp/` 內，diff／receipt／hash gate 結構性看不到。全文同上。


19. 執行者最後一行回 `DONE <PR 網址>`；卡住則回 `BLOCKED <一句原因>`。助理收交付與審查結果，依鐵律 4／6 交回修、回報停點或合併。
（鐵律 1「每 session 重讀規則」已併入「Session 開頭先讀」節。）

---

## 角色與分工（2026-11-27 repo 派工）

| 角色 | 入口 | 責任 |
| --- | --- | --- |
| 助理 | Pi 套 Claude | 一個 repo 一位；複述需求、寫施工單、派工、看進度、收審查、決定回修或合併；不自己寫程式。具名 Claude／跨模型門讀最終 diff 簽字。 |
| 執行者 | Pi 套 Codex | 依施工單修改、跑測試、開 PR 並回 `DONE <PR 網址>`；不合併、不碰正式機。 |
| 審查 | `codex exec -s read-only … </dev/null` | L3 照審，L1／L2 小改免審。只讀檢查最終 diff、授權範圍與證據，末行給 `VERDICT`；不是跨模型簽字。 |

施工單及操作入口見 `/Volumes/JCV-Projects/tools/PI-WORKFLOW.md`，不是 `herdr-brief`；spec-preflight 與領域驗收照舊。P3／P4 面向讀者的中文內容仍由 Codex 出稿及核對事實與數字、Claude 定稿；這不是 production code 分工。正式機請求寫到 `/Volumes/JCV-Projects/tools/prod-requests/`（見該目錄 `README.md`），由 MacBook Home Assistant 核對本人明確授權及範圍後才執行。送單不等於授權。

---

## 專案 gotcha（推不出來的事實）

- **命名**：只講「持倉看板」（產品）或「Agent Bridge」（LLM 面板），不混用 dashboard 等（`docs/decisions/2026-04-16-naming-portfolio-vs-agent-bridge.md`）。
- **VM**：jcv-dev `http://34.80.207.76/`（唯一 primary·webhook auto-deploy）跑全套 stack；23 個 systemd timer units（source expected：18 core + 5 FinMind warmers；20 services／43 unit files；live 數只認 installer 後 VM `systemctl list-timers` 收據·source of truth `deploy/install-cron-systemd.sh`·inventory：`docs/runbooks/vm-full-stack-sync.md` §timers）。webhook deploy：自動 stash dirty tree → 讀 deep-scan `blocksDeploy` gate（P0 block；bypass 見 runbook）→ 成功後 drop stash。bigstock `https://35.236.155.62.sslip.io/` 2026-05-21 起擱置（在線不同步不寫·user 2026-07-26 再確認棄用）。Vercel 已 disconnect（cold backup）。
- **本檔檔名**：大寫 `CLAUDE.md` 是 canonical（2026-07-25 起；Linux checkout 的官方 loader 只認大寫）。
- **FinMind**：外部資料統一入口（新聞/目標價/公開資訊）。**額度與等級都會變且變得很安靜**（08-22 掉到 Free/600、09-01 實查 level 3 Sponsor/6000），所以本檔不記數字——要用額度前當場打 `api.web.finmindtrade.com/v2/user_info`（repo 內：`api/cron/finmind-health.js`）。
- **seedData.js**：只放固定事實（代碼/產業/策略），禁 alert / todayEvent / reminder / deadline 等會過期的東西。
- **指標紀律**：MACD 必算 DIF + Signal + Histogram 三件；籌碼必 flow + stock 兩 dataset 交叉；事件復盤等 3 天再驗證。AI 分析主動用 FinMind 補資料，不等用戶。
- **評 severity 前必 grep**：沒 `file:line` 證據的 P0/P1/P2 = 瞎猜。
- **ESLint typography disable 語法**：`// eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03` 或 `-- ticket=<id> reason=<why>`；沒 `-- reason` 被退。Charter：`docs/audits/2026-05-03-codebase-rules-charter.md` + `docs/conventions.md` + `docs/decisions/2026-05-03-code-rules-governance.md`。

---

## 工作樹整潔

- 同主題只能有一個權威版本；改到同一概念的多個檔案 → STOP 找根因改一處。
- `.tmp/` 放討論過程 / brief / consensus（不進 git）；死檔案、舊備份刪掉。
- **review／派工沙箱靠 `npm run sandbox:gc` 回收**（預設 dry-run，`--apply` 才刪；判準是 PR 已結束 + HEAD 被 origin ref 涵蓋 + 沒 process 佔用 + 夠舊；別棵樹有 gc 沒模擬的 git 設定時預設留著——本機 `credential.helper` 等都算，所以實際回收要 `--apply --accept-unverified-config`，先看它印的接受清單）。手動刪清得掉單次、清不掉累積：2026-08-27 清 7.57 GiB、2026-08-30 清 4.3 GiB，每輪「已清」都是真的。量回收多少一律看 `df` 前後差，`du` 在 APFS 上會把 clone 共用的 block 重複計算（實測差六倍）。Herdr worktree 在 `~/.local/share/shepherdr/worktrees`（是否被 sandbox:gc 涵蓋未查到）。
- 多 LLM 討論用 shared-doc round-based append（一主題一檔、只 append 不刪改前 round）；細節在 consensus protocol decision。

---

## Agent skills

mattpocock/skills（`to-tickets` / `triage` / `to-spec` / `qa` / `wayfinder` 等）在本 repo 的設定。**只有這些外部 skill 讀它**；本檔鐵律仍是最高權威，衝突時鐵律贏。

### Issue tracker

Issue / PRD 走 GitHub Issues（`gh` CLI · repo `qw2811569/portfolio-dashboard`）。待修 bug 的權威來源仍是 `docs/audits/2026-07-project-backlog/`，兩邊不互搬。全文：`docs/agents/issue-tracker.md`。

### Triage labels

用預設五個 canonical 標籤（`needs-triage` / `needs-info` / `ready-for-agent` / `ready-for-human` / `wontfix`）。對照表：`docs/agents/triage-labels.md`。

### Domain docs

single-context：root `CONTEXT.md`（尚未建·由 `/domain-modeling` lazy 產）+ ADR 讀本專案的 `docs/decisions/`（**非** `docs/adr/`，本 repo 沒這目錄）。全文：`docs/agents/domain.md`。

---

## 分層與升級規則

- 記憶（user-level auto memory）只放事實；行為規則放本檔（一行 trigger + pointer）+ decision doc（全文）。
- **升級 ratchet（2026-07-29 收緊）**：同一可反證 invariant 在 **≥2 個獨立執行機會**失守（跨 session，或同 session 修正後再犯）才進本檔；同一 incident 的多個症狀只算 1 次。單次例外限**有外部 receipt 且一般 rollback 無法同時恢復原狀並消除已交付／已公開後果**、經 Codex 與 Claude 雙方明文簽字的事故（Qwen 2026-08-22 停用前為三方）。能寫成**一行 trigger + action + pointer** 才進；可機械化者 runner 必須**同 PR** 接上 CLI／CI／timer，本檔只留入口。全文：`docs/decisions/2026-07-25-claude-md-three-layer-slim.md`。
- 行數 hard cap：`npm run check:claude-md-size`（≤200，掛在 `verify:local:static`）。

<!-- jcv-work-order:begin -->
<!-- generated from qw2811569/jcv-agent-bridge:workflow/AGENTS.shared.md; sha256=44525a13a47f4f004cd8966060858a11109f628c0c3ffd469c225a1d2e6b4b81 -->
## 共用 Herdr 任務規則

規則版本：JCV-HERDR-20261127-v4。載入驗證碼：HERDR-20261127。
本段由 P2 `workflow/AGENTS.shared.md` 產生，勿在各 repo 手改。

- 各 repo 由 `asst-<repo>`（Pi 套 Claude）派工，執行者用 Pi 套 Codex 施工，Codex 只讀審查。同一來源不重複派工。
- 沿用既有 issue／施工清單與授權範圍。任務附目標、必要背景、程式位置、驗收、依賴及短續做紀錄；只存結論與證據位置，不複製聊天歷史、不另行重企畫產品。
- 一個執行者同時一張任務，在該票獨立分支／worktree 施工；不得回退他人修改或擴大寫入範圍。跨 repo 配合交由對方的 `asst-<repo>` 另行派工。
- 審查依 `~/.config/jcv-workflow/installation.json` 的 sourceRoot 下 `workflow/review-policy.md`（JCV-REVIEW-20261127-v2）分級：有效 L1/L2 在原必要同 head checks／證據完整時免逐票 AI review；L3 保留一次合格獨立 review。未知或影響不明從嚴，施工者不得自行降級；原指定 Claude／跨模型／領域門保留，同模型獨立 review 不算跨模型簽字。
- 執行者交付需 commit、PR、實跑測試、proof 及短續做紀錄，最後一行回報 `DONE <PR 網址>`，不自行合併。有效 L1/L2 免逐票 Codex 審查；L3 由 Codex 只讀審查，須達 0 blocker、0 major。第 2 輪仍有 blocker 就交本人；若只剩 major（無 blocker），自動進第 3 輪，第 3 輪仍有 blocker 或 major 才交本人。CI 與必要審查只對同一 head SHA 有效；head 變更須重跑完整 CI 並重做必要審查。免審不免 CI／native／原負件或其他原驗收門。
- 本人授權助理在同一 head SHA 的 CI 全綠、通過原驗收門且符合上一條的分級審查要求後自動合併。先跑 `gh pr update-branch <N>`；若更新失敗（如衝突、權限不足），停止、不合併。合併前須立刻重新 fetch，確認最新 base 分支（多數 repo 是 `origin/main`） 是該 PR head 的祖先，並確認同一 head 的 CI 全綠。若該 repo 的 CI 已有 up-to-date 檢查，同一 head 的這項檢查也必須為綠。不得跳過任何已有但缺少結果或未通過的檢查。上述條件都通過才跑 `gh pr merge <N> --squash --match-head-commit <sha>`；否則先 `gh pr update-branch <N>` 再重新驗證。已知限制：伺服器端沒有分支保護，從確認到合併之間仍有短暫空窗，base 分支可能前進。不得自行部署、force push、關閉原驗收門或擴大 scope。缺依賴一次列明，沿用已授權範圍，不反覆要求同一批准。
<!-- jcv-work-order:end -->
