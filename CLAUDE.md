# Claude Rules — 持倉看板（層1 · auto-load 索引）

**三層 authority**：本檔（auto-load：路由 + 鐵律 + gotcha）→ `docs/decisions/`（規則契約全文 + 歷史教訓）→ `.claude/skills/`（操作流程，觸發載入）。規則全文以 pointer 指向的 canonical 為準；本檔與 canonical 衝突時，canonical 贏。外部工具 scaffolding 文件不適用本專案。

共通工作規則（角色、審查、合併、部署、機器與資料）看 `/Volumes/JCV-Projects/tools/WORKFLOW.md`。本檔只寫這個 repo 自己的規則。

核對 `WORKFLOW.md` 2026-12-13 版時，執行 `shasum -a 256 /Volumes/JCV-Projects/tools/WORKFLOW.md`。若無法讀取原檔，改用工作樹副本 `shasum -a 256 .tmp/WORKFLOW.md`。預期 SHA-256 為 `962ea0bc62bdae35ad66cdef1a109ddaaed0f05e95291644699810e4a390c9a0`。雜湊不符或兩者皆讀不到，須停止並回報，不得沿用舊規則。

**引用本檔請用 semantic 名稱（如「鐵律 6」「§盤後新鮮度」）+ decision doc 路徑；禁止 `CLAUDE.md:行號` 式引用**（行號非 API，會漂）。

最後更新：2026-12-14（派工、審查與交接改指 `WORKFLOW.md`，保留本專案的驗收與跨模型複審要求。）

---

## 🚀 Session 開頭先讀（每次 session 都做；規則不能靠記憶）

1. `docs/NOW.md` — sprint snapshot（first-read since R32）
2. `agent-bridge-standalone/project-status.json` — 9 tab + roadmap + 分工
4. `docs/decisions/index.md` — 已決議索引（防重開舊題）
5. `docs/audits/INDEX.md` — audit 統一入口
6. 本檔與 user-level auto memory（`~/.claude/projects/<slug>/memory/MEMORY.md`）都自動載入，不必另讀；repo 內 `memory/` 是 2026-04-13 前的歷史筆記（gitignored），不是現行記憶
7. `docs/audits/2026-07-project-backlog/README.md` — ⭐ 待修 bug backlog 唯一權威（別問用戶「還有什麼 bug」、別靠記憶）

Runtime 健康接著看（舊 VM timer 已停，須核對產出日期，缺檔或過期不能當作現況）：`.tmp/server-health/latest.md` · `.tmp/deep-scan/latest.{json,md}`。
子目錄 INDEX：`docs/specs/` `docs/runbooks/` `docs/release/` `docs/research/dashboard-redesign/` 各有 `INDEX.md`。

---

## 📍 情境觸發（做 X 前先讀 Y）

- 資料誠實鐵律 → 先讀 `scripts/lib/agent-data-integrity-preamble.md`。Herdr 不注入 preamble，背景見 `docs/decisions/2026-11-13-herdr-workflow.md`。
- **開新討論前** → grep `docs/decisions/index.md`。有 decision → 遵循或寫「推翻」文件；沒有 → 討論完回寫 decision + 更新 index。
- **寫 SA/SD / product spec / scope outline 前**（討論中順手列 outline 也算）→ 跑 `spec-preflight` skill。兩個必跑 probe：`grep -rn "name:" src/lib/portfolio* src/seedData*`（每個 account 可能是獨立 persona）+ `grep -o "panelKey: '[a-z]*'" src/components/AppPanels.jsx | sort -u` + `grep -o "k: '[a-z]*'" src/lib/navigationTabs.js | sort -u`（真實頁面數）。preflight 未完成就先補齊；scope 須涵蓋既有主 feature、persona、頁面與互動，缺項先修正。違規處置依全文：`docs/decisions/2026-07-25-sa-sd-spec-preflight.md`。
- **改 src/components/ 或 src/pages/ UI 前** → `ls docs/design-handoff/*/project/v2/*-DESIGN-LOCK.md` 找對應 LOCK（沒有 = 先寫 LOCK 才能改）；reply 引用契約段落**原文 quote**；改完 `npx vitest run tests/design-fidelity/<page>` 必綠。違規處置依全文：`docs/decisions/2026-06-11-design-fidelity-gate.md`。
- **改任何有時間性資料的頁面前**（chips/daily/holdings/news/dashboard/events/research/watchlist/morning-note）→ 盤後工具鐵約 R1-R6：R1 今天沒完整快照 → 退回上一完整交易日；R2 只給盤後完整資料；R3 必標 `截至 X/XX`（共用 `<AsOfLabel>`，禁自己 `new Date()`）；R4 只有真正零歷史才空狀態（缺今天資料禁「資料更新中」類文案）；R5 單一 calendar authority（`resolveLastTradingDayKey`（`src/lib/market.js`）+ `readLatestAvailableSnapshot` walk-back（`api/_lib/snapshot-walkback.js`）；禁新增 `todayStorageDate()` 當顯示日）；R6 fallback 必誠實標示來源日。review UI PR 自問：今天缺資料是退回上一交易日、還是顯示空/今天日期？後者退回。全文：`docs/decisions/2026-06-14-post-close-data-freshness-contract.md`。
- **設計／架構** → 審查與合併依 `WORKFLOW.md`「審查與合併」，跨模型簽字依鐵律 17。分歧大才另開對照任務，兩份結果齊全後再整合。
- **用戶說「debug」或收到 bug 回報** → Debug Protocol P0-P5：P0 先重現症狀才准診斷 / P1 根因非症狀（file:line + 真資料；有掛且可用時，定位先走 codebase-memory）/ P2 審查依 `WORKFLOW.md`「審查與合併」，同一 class 第二次穿過修法時必須跨模型複審（依鐵律 17） / P3 lived-experience 驗收（真裝置含 375px + 產出物用眼睛看）/ P4 反模式掃描（mock 冒充真資料等）/ P5 新型教訓 capture。範本 `docs/templates/debug-dispatch-brief-template.md`；全文 `docs/decisions/2026-06-14-debug-protocol.md`。
- **碰 deploy / VM path / cron / nginx / PM2 / storage-adapter / CI-runner** → 鐵律 8（見下）。
- **上游 squash 合併後要 restack stacked PR** → `gh stack rebase`（自動切 `--onto`），禁手動算上游最後一個 commit；推之前先比 `git rev-parse <branch>` 與 `origin/<branch>` 確認哪層真的動了（中間層可能正在被 review，force-push 會作廢對方跑到一半的複驗）。全文：`docs/runbooks/stacked-prs.md`。
- **派工** → 依 `/Volumes/JCV-Projects/tools/WORKFLOW.md`，取代範圍見 `docs/decisions/2026-12-14-workflow-md-supersedes-pi.md`。
- **查程式碼／除錯**（有掛且可用的 codebase-memory-mcp 時）→ 圖譜「零呼叫者／不存在」結論須另以 `git grep` 與相關 source 核對當值傳遞、間接呼叫及子程序入口；查無字串不等於不存在。全文：`docs/decisions/2026-10-04-pi-collaboration-entry.md`「程式碼定位」節。
- **說「現在開始做 Podcast／現在開始做Podcast」或「錄完了該收尾」，以及做《韭菜之聲》Podcast／EP／音檔／逐字稿／Notion 上架／圖卡／短影音** → `podcast-episode` skill。兩句自然口令分別走錄前與錄後雙模型 lane；先讀 private self-media 的 audience/tone canonical 與 episode brief，canonical 不存在就 fail closed，禁套全域舊四段模板。
- **接手** → 先讀該票施工單，再依 `WORKFLOW.md` 的追蹤方式核對任務現況、停點和交付紀錄，並讀 `docs/status/current-work.md`。不確定知識庫狀態 → `docs/AI_COLLABORATION_GUIDE.md`；動 src/components 前 → `docs/conventions.md` + charter（見 gotcha 節）。

---

## 🔥 鐵律（違反過 ≥1 次的高成本規則；歷史教訓見各 decision doc）

2. **一次只做一件事**：bug fix commit 不夾 feat；「順便加 X」→ 停，記到 `project-status.json` 的 improvements。（教訓：132517f 一 commit 兩件事）
3. **三個 fix 沒解決就停**：fix-on-fix 第三次失敗 → STOP，從頭讀 code path 找根因。（教訓：禾伸堂 saga，根因在 STOCK_META hardcoded alert）
4. **Push 與合併紀律**：一票一 PR，不直推 main。施工者實跑測試，不自行合併。**main 紅燈時暫停一般合併，直到 main 恢復綠燈**。
   - 依 `WORKFLOW.md`「審查與合併」，推送前與合併前都要掃描 persona B。先更新 `origin/main`，在待推送或合併的分支核對 HEAD。將 `patterns` 設為 repo 外的完整非空私有詞表路徑（每行一個識別字串），`title_file`、`body_file` 指向待發或線上 PR 的完整標題與內文檔。內容、分支、基準、HEAD 或 PR 文案有變就重掃。不得把詞表或命中內容寫進 repo 或 log。
   - 下列指令逐筆掃描 `origin/main..HEAD` 的檔案內容、路徑及提交訊息，另掃分支名及 PR 文案。搜尋回傳 0 是命中，1 才是未命中，其他值是錯誤。任何命中、缺輸入或指令失敗都禁止推送與合併。只有整段回傳 0 才可繼續。

     ```bash
     bash -s -- "$patterns" "$title_file" "$body_file" <<'SCAN'
     set -u
     for file in "$@"; do
       [[ -f "$file" && -r "$file" && -s "$file" ]] || exit 1
     done
     patterns=$1
     scan() {
       "$@" | grep -aiF -f "$patterns" >/dev/null
       local codes=("${PIPESTATUS[@]}")
       [[ ${codes[0]} == 0 && ${codes[1]} == 1 ]] || exit 1
     }
     commits=$(git rev-list origin/main..HEAD) || exit 1
     [[ -n "$commits" ]] || exit 1
     for sha in $commits; do
       git grep -aiF -f "$patterns" "$sha" -- >/dev/null
       [[ $? == 1 ]] || exit 1
       scan git -c core.quotePath=false ls-tree -r --name-only "$sha"
       scan git log -1 --format=%B "$sha"
     done
     scan git symbolic-ref --quiet --short HEAD
     scan cat -- "$2"
     scan cat -- "$3"
     SCAN
     ```

   - 手動開 PR 時先 `git push -u origin HEAD`，再 `npm run pr:create`。
   - 用 `command -v gh` 確認執行檔。助理合併前必須先 `gh pr update-branch <N>` 更新到最新 main，失敗就停止。若 head 更新，執行 `npm run pr:ci -- --pr <N>` 重跑完整 CI 並等全綠。
   - 合併前立即 fetch，確認最新 `origin/main` 是最終 head 的祖先。同一 head SHA 的必要 CI 檢查全數 `completed/success`，必要簽字與領域驗收齊全。需要審查的等級（依 `WORKFLOW.md`）須 0 blocker／0 major。以上條件都滿足後，助理才用 `gh pr merge <N> --squash --match-head-commit <sha>` 合併。head 變動就停下重驗，缺 checks、取消、跳過或逾時不算綠。
   - main-safety 不裝，不用舊 merge／queue／batch 入口。權限被擋或 main 紅燈時的交接見 `/Volumes/JCV-Projects/tools/WORKFLOW.md`。
   - 舊 VM 停機期間，合併後只回報合併結果，不以合併宣告部署完成。正式機操作另寫單交 MacBook Home Assistant。實際換版後依 `DEPLOY.md` 驗收，讀回 `release-manifest.json` 的 `targetSha`，確認等於預定部署的 squash SHA 才能回報部署完成。
5. **React/runtime/router 改動要瀏覽器驗**：`verify:local` 必要不充分；用任務的 herdr-browser 真頁面點過，截圖放 proof。（教訓：useNavigate 無 Router context crash，unit mock 抓不到）
6. **只讀審查**依 `/Volumes/JCV-Projects/tools/WORKFLOW.md`「審查與合併」。逐條回應見鐵律 12。鐵律 17 及本人或 decision 指定的跨模型簽字仍須完成。Brief 不算 ground truth。
7. 本人明說「你們／一起」才開兩個任務，由不同模型各自交付。兩份交齊後，整合者須讀兩份原文再整合。
8. **infra/deploy/env 的 GO 必附 environment-faithful 反證**：三層 GO（static → replay → mutate；無 replay evidence 不得授權 live mutation）；雙軸計分（Code Correctness + Live-Readiness，任一 < 8 不 ship；無 live evidence 的 10/10 = 8/10-static）；reviewer 附 methodology tag（live-ssh / static-diff / stale-tree）；GO 時寫 execution charter + 單一停點；只跑 content-addressed 已審 artifact；verify oracle 從封存 live baseline 產生。缺少所宣告 GO 層級要求的證據，就不得宣告該層級；違規時依原契約補 live evidence 並滿足該層級驗收後，才能重新 GO，不因此取得未授權的 live 操作權。其餘違規處置依全文：`docs/decisions/2026-07-21-go-environment-faithful-evidence.md`。
9. 執行者一票交付後不自行接下一件。下一張由助理確認授權、寫施工單，依 `WORKFLOW.md` 派工及追蹤進度。遇到停點須交代原因和續做位置。
10. 每週安排一次 automation 回顧，讀上週已完成任務的交付紀錄，落地至少一個改進。
11. **Semantic-class closure gate**：修「錯誤數值/文案印給使用者」類 finding，動手前必填五欄（INVARIANT / DISCOVERY / SURFACES / BOUNDARY_MATRIX / MUTATION_EVIDENCE），任一空白 = NOT DONE 不得 merge。DISCOVERY 錨點必須語法型（貼 rg output，「沒有其他 surface」無 grep = 無效聲明）；mutation 測試須還原 pre-fix 變紅才算 tooth；每關一個 class 留一支 `check:*` gate；實作者不得自證，mutation 證據由另一方驗。全文：`docs/decisions/2026-07-25-semantic-class-closure-gate.md`。
12. 施工者在 PR 內文逐條記錄審查意見的採納或駁回及理由。若 `WORKFLOW.md` 另指定記錄位置，以該處為準。
13. **不叫用戶操作瀏覽器 / devtools**：持倉資料問題走程式正規流程重現，禁叫 user 開 Console 貼指令。
14. **A/B level 決策不問用戶**：LLM 間能決議的自己決、寫 decision、執行；只在 spec 歧異 / 商業判斷 / 不可逆才問。程式碼問題直接開 multi-LLM round 找共識，分歧才問。

15. **確定性重複流程進 runner**：輸出若由輸入完全決定且會再跑，做成一支可重跑指令**並接上 CLI／CI／timer**；不派 LLM 照散文 SOP 操作（散文 SOP＝延後的決策，每跑一次付一次；工具存在≠工具會跑）。全文：`docs/decisions/2026-07-28-mechanical-work-needs-a-runner.md`。

16. **事故修法要有端到端 witness；證據型態要匹配 claim 型態**：動態 claim（會不會跑／可不可達／會不會清）必須從被測程序**外**觀察，source assertion 只能補充定位；expected 永不從 actual 的來源取；清理要在它要清理的那個失敗模式裡也跑得到（`afterAll` 只能是 fast path）；tracked 產出物換一個乾淨 root 重生要 byte-equivalent；同一 semantic class 連續兩次穿過修法＝停下重審模型，不是再加一條窄 gate。全文：`docs/decisions/2026-07-31-incident-fix-needs-end-to-end-witness.md`。

17. **破壞性裁決必須跨模型複審**：delete disposition，以及任何**作為刪除依據**的 `SUPERSEDED`／`COVERED` 判定 → merge 或刪除前必經**非執行模型**複審。由非施工模型審查或簽字（施工是 Codex 時為 Claude）；助理與施工者同一家模型時不能簽，同家模型的審查和修正輪都不算。receipt 缺 `cross_model_review` 欄＝fail closed。（教訓：13 包裡唯一跨模型審查的那組被挖出 3 個真缺陷，而唯一實際執行的刪除零跨模型審查。）全文：`docs/decisions/2026-08-08-destructive-verdicts-and-verifier-environments.md`。
18. **驗證者的環境要有 manifest**：驗證在 repo 外環境跑（venv／node_modules／容器）→ 交付必附該環境 freeze（`pip freeze`／`npm ls --all`），缺檔視同未交付。**所有 gate 都讀 repo 狀態，沒有 gate 讀驗證者環境**——venv 住在 gitignore 的 `.tmp/` 內，diff／receipt／hash gate 結構性看不到。全文同上。


19. 交付與遇阻回報依 `/Volumes/JCV-Projects/tools/WORKFLOW.md`。回修與合併見鐵律 4、6。
（鐵律 1「每 session 重讀規則」已併入「Session 開頭先讀」節。）

---

## 角色與分工

本專案仍須通過 spec-preflight 與各領域驗收。

P3／P4 面向讀者的中文內容仍由 Codex 出稿及核對事實與數字、Claude 定稿；這不是 production code 分工。正式機請求寫到 `/Volumes/JCV-Projects/tools/prod-requests/`（見該目錄 `README.md`），由 MacBook Home Assistant 核對本人明確授權及範圍後才執行。送單不等於授權。

---

## 專案 gotcha（推不出來的事實）

- **命名**：只講「持倉看板」（產品）或「Agent Bridge」（LLM 面板），不混用 dashboard 等（`docs/decisions/2026-04-16-naming-portfolio-vs-agent-bridge.md`）。
- **部署環境**：舊 VM 已停機，原 webhook 自動部署與 `verify:vm:fullstack` 不適用於現行正式版。主機狀態見 `docs/NOW.md`「Active Host / Runtime」，正式版換版與驗收見 `DEPLOY.md`。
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
